import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampRectToWorkArea,
  findDisplayContainingRect,
  reconcileCurrentBounds,
  resolveWindowBounds,
  topologyFingerprint
} from './window-topology.ts'
import type { DisplayTopology } from './window-topology.ts'

const primary: DisplayTopology = {
  id: 1,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
  rotation: 0,
  internal: false
}

const secondary: DisplayTopology = {
  id: 2,
  x: 1920,
  y: 0,
  width: 1920,
  height: 1080,
  workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
  rotation: 0,
  internal: false
}

test('first launch on one screen keeps the historical centered 1000x600 placement', () => {
  const result = resolveWindowBounds(undefined, { width: 1000, height: 600 }, [primary], { primaryDisplayId: 1 })
  assert.deepEqual(result.bounds, { x: 460, y: 240, width: 1000, height: 600 })
  assert.equal(result.displayId, 1)
  assert.equal(result.reason, 'first-launch-default')
})

test('independent dual-screen states remain unchanged while both displays are present', () => {
  const main = resolveWindowBounds(
    { x: 460, y: 220, width: 1000, height: 600, displayId: 1, topology: [primary, secondary] },
    { width: 1000, height: 600 },
    [primary, secondary],
    { primaryDisplayId: 1 }
  )
  const second = resolveWindowBounds(
    { x: 2380, y: 220, width: 1000, height: 600, displayId: 2, topology: [primary, secondary] },
    { width: 1000, height: 600 },
    [primary, secondary],
    { primaryDisplayId: 1 }
  )
  assert.deepEqual(main.bounds, { x: 460, y: 220, width: 1000, height: 600 })
  assert.deepEqual(second.bounds, { x: 2380, y: 220, width: 1000, height: 600 })
  assert.equal(main.displayId, 1)
  assert.equal(second.displayId, 2)
  assert.equal(main.reason, 'restored-visible')
  assert.equal(second.reason, 'restored-visible')
  assert.notDeepEqual(main.bounds, second.bounds)
})

test('a window on the removed secondary display is adjudicated into the remaining work area', () => {
  const result = resolveWindowBounds(
    { x: 2380, y: 220, width: 1000, height: 600, displayId: 2, topology: [primary, secondary] },
    { width: 1000, height: 600 },
    [primary],
    { primaryDisplayId: 1 }
  )
  assert.deepEqual(result.bounds, { x: 920, y: 220, width: 1000, height: 600 })
  assert.equal(result.displayId, 1)
  assert.equal(result.reason, 'moved-to-remaining-display')
  assert.ok(result.bounds.x + result.bounds.width <= primary.workArea.x + primary.workArea.width)
  assert.ok(result.bounds.y + result.bounds.height <= primary.workArea.y + primary.workArea.height)
})

test('the main window already on the primary display survives topology removal without coordinate reset', () => {
  const result = resolveWindowBounds(
    { x: 460, y: 220, width: 1000, height: 600, displayId: 1, topology: [primary, secondary] },
    { width: 1000, height: 600 },
    [primary],
    { primaryDisplayId: 1 }
  )
  assert.deepEqual(result.bounds, { x: 460, y: 220, width: 1000, height: 600 })
  assert.equal(result.changed, false)
  assert.equal(result.reason, 'restored-visible')
})

test('clamping uses the work area so a taskbar cannot leave the page below the visible region', () => {
  const clamped = clampRectToWorkArea({ x: 3000, y: 900, width: 1000, height: 600 }, primary.workArea)
  assert.deepEqual(clamped, { x: 920, y: 440, width: 1000, height: 600 })
  assert.ok(clamped.y + clamped.height <= primary.workArea.y + primary.workArea.height)
})

test('runtime display removal reconciles the actual current bounds', () => {
  const result = reconcileCurrentBounds({ x: 2380, y: 220, width: 1000, height: 600 }, [primary], {
    primaryDisplayId: 1
  })
  assert.deepEqual(result.bounds, { x: 920, y: 220, width: 1000, height: 600 })
  assert.equal(result.displayId, 1)
  assert.equal(result.changed, true)
})

test('topology fingerprint changes when a display is removed but is stable for the same topology', () => {
  const dual = topologyFingerprint([primary, secondary])
  const single = topologyFingerprint([primary])
  assert.notEqual(dual, single)
  assert.equal(dual, topologyFingerprint([secondary, primary]))
  assert.equal(single, topologyFingerprint([primary]))
})

test('topology fingerprint survives display ID renumbering at the same geometry', () => {
  assert.equal(topologyFingerprint([primary]), topologyFingerprint([{ ...primary, id: 77 }]))
})

test('a completely off-screen rect has no containing display', () => {
  assert.equal(findDisplayContainingRect([primary, secondary], { x: 9000, y: 2000, width: 1000, height: 600 }), undefined)
  assert.equal(findDisplayContainingRect([primary, secondary], { x: 100, y: 100, width: 1000, height: 600 })?.id, 1)
})
