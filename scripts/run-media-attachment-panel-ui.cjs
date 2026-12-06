const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules/esbuild')
const { JSDOM, VirtualConsole } = require('/home/liiing/feedback/uidreczz28hSgU1LQ21/node_modules/jsdom')

const ROOT = path.resolve(__dirname, '..')
const OUTPUT_DIR = path.join(ROOT, 'artifacts', 'media-draft-ownership', 'ui-dom')
const BUNDLE = '/tmp/media-ownership-panel-ui-bundle.js'
fs.mkdirSync(OUTPUT_DIR, { recursive: true })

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
async function waitFor(predicate, timeout = 5000, label = 'condition') {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      if (predicate()) return
    } catch {}
    await wait(20)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function text(selector) {
  return (document.querySelector(selector)?.textContent || '').replace(/\s+/g, ' ').trim()
}

function snapshot(name) {
  fs.writeFileSync(path.join(OUTPUT_DIR, `${name}.html`), document.getElementById('root').innerHTML, 'utf8')
}

async function buildBundle() {
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'scripts/media-ownership-ui/harness-entry.tsx')],
    outfile: BUNDLE,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120'],
    jsx: 'automatic',
    logLevel: 'warning',
    alias: {
      react: '/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules/react',
      'react-dom': '/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules/react-dom',
      'react-dom/client': '/home/liiing/feedback/uidreczz28hkZBVVgz2/node_modules/react-dom/client.js',
      'react-intl': path.join(ROOT, 'scripts/media-ownership-ui/intl-stub.tsx'),
      'react-icons/fa6': path.join(ROOT, 'scripts/media-ownership-ui/icons-stub.tsx')
    }
  })
}

async function main() {
  await buildBundle()
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => consoleErrors.push(String(error?.stack || error)))
  virtualConsole.on('error', (...args) => consoleErrors.push(args.map(String).join(' ')))

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'file:///tmp/media-ownership-ui/index.html',
    pretendToBeVisual: true,
    virtualConsole
  })
  const { window } = dom
  global.window = window
  global.document = window.document
  global.navigator = window.navigator
  global.HTMLElement = window.HTMLElement
  global.Element = window.Element
  global.Node = window.Node
  global.Event = window.Event
  global.MouseEvent = window.MouseEvent
  global.KeyboardEvent = window.KeyboardEvent
  global.DOMException = window.DOMException || global.DOMException
  global.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0)
  global.cancelAnimationFrame = id => clearTimeout(id)

  require(BUNDLE)
  await waitFor(() => document.querySelector('[data-testid="start-upload-a"]'), 5000, 'harness mount')

  document.querySelector('[data-testid="start-upload-a"]').click()
  await waitFor(() => text('[data-testid^="progress-percent-"]') === '45%', 5000, '45% progress')
  const progressButton = document.querySelector('[data-testid^="cancel-upload-"]')
  check('Attachment panel renders an active cancel control at 45%', Boolean(progressButton), text('[data-testid^="upload-progress-"]'))
  const cardBeforeCancel = document.querySelector('div[data-testid^="media-attachment-media-task-"]')
  check(
    'Upload card carries draft A ownership before cancel',
    cardBeforeCancel?.dataset.draftId === 'ui-draft-alpha' && cardBeforeCancel?.dataset.accountId === '1',
    JSON.stringify(cardBeforeCancel?.dataset)
  )

  progressButton.click()
  await waitFor(() => document.querySelector('[data-testid^="canceled-state-"]'), 5000, 'canceled card')
  await wait(100)
  const canceledCard = document.querySelector('div[data-testid^="media-attachment-media-task-"]')
  const resumeButton = document.querySelector('[data-testid^="resume-upload-"]')
  check(
    'Cancel stops progress and renders retained-file canceled state',
    canceledCard?.dataset.state === 'cancelled' && text('[data-testid^="canceled-label-"]').includes('45%'),
    `${canceledCard?.dataset.state}; ${text('[data-testid^="canceled-label-"]')}`
  )
  check(
    'Canceled card exposes resume action and remains owned by draft A',
    Boolean(resumeButton) && canceledCard?.dataset.draftId === 'ui-draft-alpha',
    JSON.stringify(canceledCard?.dataset)
  )
  snapshot('01-draft-a-canceled-retained')

  document.querySelector('[data-testid="switch-to-b"]').click()
  await waitFor(() => text('[data-testid="current-draft"]') === 'ui-draft-beta-reply', 5000, 'switch to B')
  await waitFor(() => document.querySelector('[data-testid="panel-empty"]'), 5000, 'B empty panel')
  check(
    'Draft B attachment panel is empty while A upload is canceled',
    document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length === 0,
    `cards=${document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length}`
  )
  check(
    'Draft B context shows its own draft id',
    text('[data-testid="current-draft"]') === 'ui-draft-beta-reply',
    text('[data-testid="current-draft"]')
  )
  snapshot('02-draft-b-isolated')

  await wait(350)
  const flow = global.__MEDIA_UI_FLOW__
  const aTask = Object.values(flow.manager.getSnapshot().tasks)[0]
  check(
    'Late A upload resolution is ignored after switching to B',
    aTask.state === 'cancelled' && aTask.late_result_ignored === true && aTask.media === null,
    JSON.stringify({ state: aTask.state, ignored: aTask.late_result_ignored, media: aTask.media })
  )
  check(
    'No late A media reference leaked into draft B',
    !flow.manager.getSnapshot().drafts['ui-draft-beta-reply']?.media_ids?.includes('ui-late-media-A'),
    JSON.stringify(flow.manager.getSnapshot().drafts)
  )
  check(
    'DOM still shows empty B panel after late response',
    Boolean(document.querySelector('[data-testid="panel-empty"]')),
    text('[data-testid="panel-zone"]')
  )

  document.querySelector('[data-testid="switch-to-a"]').click()
  await waitFor(() => document.querySelector('[data-testid^="canceled-state-"]'), 5000, 'return to A canceled card')
  check(
    'Returning to A restores the canceled resumable card from ownership state',
    document.querySelector('div[data-testid^="media-attachment-media-task-"]')?.dataset.state === 'cancelled',
    document.querySelector('div[data-testid^="media-attachment-media-task-"]')?.dataset.state
  )

  document.querySelector('[data-testid^="resume-upload-"]').click()
  await waitFor(() => document.querySelector('[data-testid^="edit-media-media-task-"]'), 5000, 'resumed uploaded card')
  await wait(100)
  const resumedCard = document.querySelector('div[data-testid^="media-attachment-media-task-"]')
  check(
    'Resume from retained task renders uploaded attachment only in A',
    resumedCard?.dataset.state === 'uploaded' &&
      resumedCard?.dataset.draftId === 'ui-draft-alpha' &&
      resumedCard?.dataset.taskId === aTask.task_id,
    JSON.stringify(resumedCard?.dataset)
  )
  check(
    'Resumed media id is owned by draft A',
    flow.manager.getSnapshot().drafts['ui-draft-alpha']?.media_ids?.includes('ui-resume-media-A'),
    JSON.stringify(flow.manager.getSnapshot().drafts['ui-draft-alpha'])
  )
  snapshot('03-draft-a-resumed')

  document.querySelector('[data-testid="delete-draft-a"]').click()
  await waitFor(() => document.querySelector('[data-testid="panel-empty"]'), 5000, 'draft A deleted panel empty')
  await wait(100)
  check(
    'Deleting draft A removes ownership task and draft record from UI store',
    !flow.manager.getSnapshot().tasks[aTask.task_id] && !flow.manager.getSnapshot().drafts['ui-draft-alpha'],
    JSON.stringify(flow.manager.getSnapshot().drafts)
  )
  check(
    'Attachment panel no longer renders A media after draft deletion',
    document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length === 0,
    `cards=${document.querySelectorAll('div[data-testid^="media-attachment-media-task-"]').length}`
  )
  snapshot('04-draft-a-deleted')

  const passed = checks.filter(item => item.passed).length
  const result = {
    task: 'Actual MediaAttachmentPanel + MediaDraftOwnershipManager in jsdom',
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
  fs.writeFileSync(path.join(OUTPUT_DIR, 'ui_dom_result.json'), `${JSON.stringify(result, null, 2)}\n`)
  console.log(`UI_DOM_FLOW_RESULT: ${passed}/${checks.length}; consoleErrors=${consoleErrors.length}`)
  if (passed !== checks.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
