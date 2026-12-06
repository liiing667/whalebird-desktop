import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  freezeSession,
  initialSessionState,
  isAuthorizationError,
  isFrozen,
  reauthorizeSession,
  refreshSucceeded
} from '../session-state.ts'

test('initial session is active at generation zero', () => {
  const state = initialSessionState()
  assert.equal(state.status, 'active')
  assert.equal(state.generation, 0)
  assert.equal(isFrozen(state), false)
})

test('a refresh failure freezes the session without changing the generation', () => {
  const frozen = freezeSession(initialSessionState(3))
  assert.equal(frozen.status, 'frozen')
  assert.equal(frozen.generation, 3)
  assert.equal(isFrozen(frozen), true)
})

test('a short-lived token refresh keeps the same generation so streaming is not interrupted', () => {
  const active = refreshSucceeded(freezeSession(initialSessionState(2)))
  assert.equal(active.status, 'active')
  assert.equal(active.generation, 2)
})

test('re-authorization recovers the session and increments the generation', () => {
  const reauthorized = reauthorizeSession(freezeSession(initialSessionState(4)))
  assert.equal(reauthorized.status, 'active')
  assert.equal(reauthorized.generation, 5)
})

test('repeated re-authorizations keep incrementing the generation', () => {
  let state = initialSessionState()
  for (let i = 1; i <= 3; i++) {
    state = reauthorizeSession(state)
    assert.equal(state.generation, i)
  }
})

test('authorization errors are detected for axios-like and streaming errors', () => {
  assert.equal(isAuthorizationError({ response: { status: 401 } }), true)
  assert.equal(isAuthorizationError({ response: { status: 403 } }), true)
  assert.equal(isAuthorizationError({ statusCode: 401 }), true)
  assert.equal(isAuthorizationError(new Error('Request failed with status code 401')), true)
  assert.equal(isAuthorizationError(new Error('Unauthorized')), true)
  assert.equal(isAuthorizationError({ response: { status: 500 } }), false)
  assert.equal(isAuthorizationError(new Error('network down')), false)
  assert.equal(isAuthorizationError(null), false)
  assert.equal(isAuthorizationError(undefined), false)
})
