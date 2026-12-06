const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules/esbuild')
const { JSDOM, VirtualConsole } = require('/home/liiing/feedback/uidreczz28hSgU1LQ21/node_modules/jsdom')

const ROOT = path.resolve(__dirname, '..')
const OUTPUT_DIR = path.join(ROOT, 'artifacts', 'media-draft-ownership', 'compose-ui-dom')
const BUNDLE = '/tmp/media-compose-ui-bundle.js'
fs.mkdirSync(OUTPUT_DIR, { recursive: true })

const SHARED_NODE_MODULES = '/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules'
const checks = []
const consoleErrors = []
const originalConsoleError = console.error
console.error = (...args) => {
  consoleErrors.push(args.map(arg => (arg instanceof Error ? arg.stack || arg.message : String(arg))).join(' '))
  originalConsoleError(...args)
}

function check(name, condition, detail = '') {
  const passed = Boolean(condition)
  checks.push({ name, passed, detail: String(detail) })
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${name}${detail ? ` — ${detail}` : ''}`)
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate, timeout = 8000, label = 'condition') {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      if (predicate()) return
    } catch {}
    await wait(20)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const text = selector => (document.querySelector(selector)?.textContent || '').replace(/\s+/g, ' ').trim()
const card = () => document.querySelector('div[data-testid^="media-attachment-media-task-"]')
const snapshot = name => fs.writeFileSync(path.join(OUTPUT_DIR, `${name}.html`), document.getElementById('root').innerHTML, 'utf8')

async function buildBundle() {
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'scripts/media-compose-ui/compose-harness-entry.tsx')],
    outfile: BUNDLE,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120'],
    jsx: 'automatic',
    logLevel: 'warning',
    alias: {
      react: `${SHARED_NODE_MODULES}/react`,
      'react-dom': `${SHARED_NODE_MODULES}/react-dom`,
      'react-dom/client': `${SHARED_NODE_MODULES}/react-dom/client.js`,
      'react-intl': path.join(ROOT, 'scripts/media-ownership-ui/intl-stub.tsx'),
      'react-icons/fa6': path.join(ROOT, 'scripts/media-compose-ui/stubs/icons.tsx'),
      '@material-tailwind/react': path.join(ROOT, 'scripts/media-compose-ui/stubs/material.tsx'),
      '@/provider/toast': path.join(ROOT, 'scripts/media-compose-ui/stubs/toast.ts'),
      '@/db': path.join(ROOT, 'scripts/media-compose-ui/stubs/db.ts'),
      '@emoji-mart/react': path.join(ROOT, 'scripts/media-compose-ui/stubs/emoji-mart.tsx'),
      megalodon: path.join(ROOT, 'scripts/media-compose-ui/stubs/megalodon.ts'),
      '@/utils/emojiData': path.join(ROOT, 'renderer/utils/emojiData.ts')
    }
  })
}

function selectMediaFile(fileName) {
  const input = document.getElementById('file')
  if (!input) throw new Error('Hidden file input not found')
  const file = new window.File([new Uint8Array(1200).fill(9)], fileName, { type: 'image/png' })
  Object.defineProperty(input, 'files', { value: { item: () => file, length: 1 }, configurable: true })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
}

function readOwnership() {
  return JSON.parse(global.localStorage.getItem('whalebird:media-draft-ownership:v1') || '{"version":1,"tasks":{},"drafts":{}}')
}

function readDraft(draftId) {
  const raw = global.localStorage.getItem(`whalebird:draft:v2:${draftId}`)
  return raw ? JSON.parse(raw) : null
}

async function main() {
  await buildBundle()
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => consoleErrors.push(String(error?.stack || error)))
  virtualConsole.on('error', (...args) => consoleErrors.push(args.map(String).join(' ')))

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/media-compose-ui/',
    pretendToBeVisual: true,
    virtualConsole
  })
  const { window } = dom
  global.window = window
  global.document = window.document
  global.navigator = window.navigator
  global.localStorage = window.localStorage
  global.HTMLElement = window.HTMLElement
  global.Element = window.Element
  global.Node = window.Node
  global.Event = window.Event
  global.MouseEvent = window.MouseEvent
  global.KeyboardEvent = window.KeyboardEvent
  global.File = window.File
  global.URL = window.URL
  if (typeof global.URL.createObjectURL !== 'function') {
    global.URL.createObjectURL = () => 'blob:http://localhost/media-ownership-mock-preview'
  }
  if (typeof global.URL.revokeObjectURL !== 'function') {
    global.URL.revokeObjectURL = () => undefined
  }
  global.DOMException = window.DOMException || global.DOMException
  global.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0)
  global.cancelAnimationFrame = id => clearTimeout(id)
  window.confirm = () => true

  require(BUNDLE)
  await waitFor(() => document.querySelector('[data-testid="compose-switch-a"]'), 5000, 'Compose harness mount')
  await waitFor(() => document.getElementById('file'), 5000, 'file input')
  await wait(200)

  selectMediaFile('desktop-compose-ownership-a.png')
  await waitFor(() => document.querySelector('[data-testid^="cancel-upload-"]'), 8000, 'Compose upload cancel control')
  const uploadingCard = card()
  check(
    'Actual Compose renders upload card with draft A ownership',
    uploadingCard?.dataset.draftId === 'draft-1-new' &&
      uploadingCard?.dataset.accountId === '1' &&
      uploadingCard?.dataset.state === 'uploading',
    JSON.stringify(uploadingCard?.dataset)
  )
  await waitFor(() => Object.keys(readOwnership().tasks).length === 1, 5000, 'Compose ownership task persisted')
  snapshot('01-compose-a-uploading')

  document.querySelector('[data-testid^="cancel-upload-"]').click()
  await waitFor(() => document.querySelector('[data-testid^="canceled-state-"]'), 5000, 'Compose canceled state')
  await wait(150)
  const canceledCard = card()
  check(
    'Actual Compose cancel updates attachment panel to retained canceled state',
    canceledCard?.dataset.state === 'cancelled' && Boolean(document.querySelector('[data-testid^="resume-upload-"]')),
    JSON.stringify(canceledCard?.dataset)
  )
  const ownershipAfterCancel = readOwnership()
  const taskAfterCancel = Object.values(ownershipAfterCancel.tasks)[0]
  check(
    'Compose default ownership store persists task bound to draft-1-new/account 1',
    taskAfterCancel?.draft_id === 'draft-1-new' && taskAfterCancel?.account_id === '1' && taskAfterCancel?.state === 'cancelled',
    JSON.stringify(taskAfterCancel)
  )
  check('Compose draft content is persisted under draft-1-new', Boolean(readDraft('draft-1-new')), 'localStorage draft key')
  snapshot('02-compose-a-canceled')

  const composeUi = global.__COMPOSE_UI__
  await wait(100)
  composeUi.uploads[0].resolve({
    data: {
      id: 'compose-late-A-9090',
      type: 'image',
      url: 'https://media.example/late',
      preview_url: 'https://media.example/late.png',
      description: 'LATE'
    }
  })
  await wait(400)
  const ownershipAfterLate = readOwnership()
  const taskAfterLate = Object.values(ownershipAfterLate.tasks)[0]
  check(
    'Late Compose upload resolution does not attach after cancel',
    taskAfterLate.state === 'cancelled' && !ownershipAfterLate.drafts['draft-1-new']?.media_ids?.includes('compose-late-A-9090'),
    JSON.stringify({
      state: taskAfterLate.state,
      media: taskAfterLate.media,
      mediaIds: ownershipAfterLate.drafts['draft-1-new']?.media_ids
    })
  )

  document.querySelector('[data-testid="compose-switch-b"]').click()
  await waitFor(() => (document.getElementById('body')?.value || '').includes('@bob@b.example'), 8000, 'draft B reply mentions')
  await wait(300)
  check(
    'Switching to draft B renders no A media card in actual Compose panel',
    document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length === 0,
    `cards=${document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length}`
  )
  const ownershipOnB = readOwnership()
  check(
    'Ownership storage has no task bound to draft-1-status-42',
    !Object.values(ownershipOnB.tasks).some(task => task.draft_id === 'draft-1-status-42'),
    Object.values(ownershipOnB.tasks)
      .map(task => task.draft_id)
      .join(',')
  )
  check(
    'Draft B content is separate and contains reply mention',
    (readDraft('draft-1-status-42')?.body || '').includes('@bob@b.example'),
    readDraft('draft-1-status-42')?.body
  )
  snapshot('03-compose-b-isolated')

  document.querySelector('[data-testid="compose-switch-a"]').click()
  await waitFor(() => document.querySelector('[data-testid^="canceled-state-"]'), 8000, 'return to Compose A canceled card')
  check(
    'Returning to A restores canceled card through Compose draft + ownership reconciliation',
    card()?.dataset.state === 'cancelled',
    JSON.stringify(card()?.dataset)
  )

  document.querySelector('[data-testid^="resume-upload-"]').click()
  await waitFor(() => document.querySelector('[data-testid^="edit-media-media-task-"]'), 8000, 'Compose resume completed')
  await wait(200)
  const resumedCard = card()
  const ownershipAfterResume = readOwnership()
  const resumedTask = Object.values(ownershipAfterResume.tasks)[0]
  check(
    'Resume through actual Compose completes and attaches only to draft A',
    resumedCard?.dataset.state === 'uploaded' &&
      resumedCard?.dataset.draftId === 'draft-1-new' &&
      ownershipAfterResume.drafts['draft-1-new']?.media_ids?.includes('compose-resume-media-2'),
    JSON.stringify({
      card: resumedCard?.dataset,
      mediaIds: ownershipAfterResume.drafts['draft-1-new']?.media_ids,
      taskState: resumedTask?.state
    })
  )
  snapshot('04-compose-a-resumed')

  document.querySelector('[data-testid="discard-draft"]').click()
  await waitFor(
    () => document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length === 0,
    8000,
    'Compose draft deleted and panel cleared'
  )
  await wait(300)
  const ownershipAfterDelete = readOwnership()
  check(
    'Deleting draft through Compose trash removes ownership rows and references',
    Object.keys(ownershipAfterDelete.tasks).length === 0 && Object.keys(ownershipAfterDelete.drafts).length === 0,
    JSON.stringify(ownershipAfterDelete)
  )
  check(
    'Deleting draft through Compose removes draft body storage key',
    readDraft('draft-1-new') === null,
    'draft-1-new localStorage key absent'
  )
  check(
    'Delete cleanup does not recreate draft B ownership/content unexpectedly',
    Object.keys(ownershipAfterDelete.drafts).length === 0,
    JSON.stringify(ownershipAfterDelete.drafts)
  )
  snapshot('05-compose-a-deleted')

  const passed = checks.filter(item => item.passed).length
  const result = {
    task: 'Actual Compose.tsx + MediaAttachmentPanel.tsx in jsdom with stubbed platform UI',
    finishedAt: new Date().toISOString(),
    ok: passed === checks.length,
    passed,
    total: checks.length,
    consoleErrors,
    checks,
    snapshots: fs
      .readdirSync(OUTPUT_DIR)
      .filter(name => name.endsWith('.html'))
      .sort()
  }
  fs.writeFileSync(path.join(OUTPUT_DIR, 'compose_ui_result.json'), `${JSON.stringify(result, null, 2)}\n`)
  console.log(`COMPOSE_UI_FLOW_RESULT: ${passed}/${checks.length}; consoleErrors=${consoleErrors.length}`)
  if (passed !== checks.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
