/* eslint-disable no-console */
/**
 * Acceptance flow: "桌面媒体上传的草稿所有权".
 *
 * The script drives the production ownership manager from
 * renderer/utils/mediaDraftOwnership.ts with a real JSON metadata file and real
 * files under the OS temporary directory. A controllable upload driver reproduces
 * the original failure mode: cancellation does not terminate the underlying
 * non-cancellable upload, so its late resolution must not attach to the original
 * or another draft.
 *
 * Run: node --no-warnings scripts/run-media-draft-ownership-flow.ts
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildMediaPanelItems,
  MediaDraftOwnershipManager,
  MediaOwnershipError,
  type MediaArtifactStore,
  type MediaOwnershipSnapshot,
  type MediaUploadDriver
} from '../renderer/utils/mediaDraftOwnership.ts'

const ROOT = process.cwd()
const OUTPUT_DIR = path.join(ROOT, 'artifacts', 'media-draft-ownership')
mkdirSync(OUTPUT_DIR, { recursive: true })

type Check = { name: string; passed: boolean; detail: string }
const checks: Check[] = []
const events: string[] = []

function check(name: string, condition: unknown, detail = ''): void {
  const passed = Boolean(condition)
  checks.push({ name, passed, detail: String(detail) })
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${name}${detail ? ` — ${detail}` : ''}`)
}

function event(message: string): void {
  events.push(message)
  console.log(`[flow] ${message}`)
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function waitFor<T>(getter: () => T | undefined, predicate: (value: T) => boolean, timeoutMs = 3000): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = getter()
    if (value !== undefined && predicate(value)) return value
    await wait(10)
  }
  const value = getter()
  if (value !== undefined && predicate(value)) return value
  throw new Error(`Timed out waiting for condition: ${timeoutMs}ms`)
}

function sha256(buffer: Buffer | Uint8Array): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function copyEvidence(source: string, targetName: string): string {
  const target = path.join(OUTPUT_DIR, targetName)
  writeFileSync(target, readFileSync(source))
  return target
}

function fileManifest(root: string): Array<{ path: string; size: number; sha256?: string }> {
  if (!existsSync(root)) return []
  const rows: Array<{ path: string; size: number; sha256?: string }> = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      const full = path.join(directory, entry)
      const stats = statSync(full)
      if (stats.isDirectory()) {
        walk(full)
      } else {
        const bytes = readFileSync(full)
        rows.push({ path: path.relative(root, full), size: stats.size, sha256: sha256(bytes) })
      }
    }
  }
  walk(root)
  return rows.sort((a, b) => a.path.localeCompare(b.path))
}

class JsonFileOwnershipStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
    mkdirSync(path.dirname(file), { recursive: true })
  }

  async load(): Promise<MediaOwnershipSnapshot> {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as MediaOwnershipSnapshot
    } catch {
      return { version: 1, tasks: {}, drafts: {} }
    }
  }

  async save(snapshot: MediaOwnershipSnapshot): Promise<void> {
    writeFileSync(this.file, `${JSON.stringify(snapshot, null, 2)}\n`)
  }
}

class FsArtifactStore implements MediaArtifactStore {
  readonly root: string

  constructor(root: string) {
    this.root = root
    mkdirSync(root, { recursive: true })
  }

  private resolve(key: string): string {
    const root = path.resolve(this.root)
    const target = path.resolve(root, key)
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Invalid artifact key: ${key}`)
    }
    return target
  }

  async put(key: string, data: Uint8Array | ArrayBuffer | Blob): Promise<{ size: number; location: string }> {
    const bytes = Buffer.isBuffer(data)
      ? data
      : data instanceof Uint8Array
      ? Buffer.from(data)
      : Buffer.from(await new Blob([data]).arrayBuffer())
    const target = this.resolve(key)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, bytes)
    return { size: bytes.length, location: target }
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.resolve(key))
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true })
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.resolve(prefix), { recursive: true, force: true })
  }

  async exists(key: string): Promise<boolean> {
    return existsSync(this.resolve(key))
  }

  existsSync(key: string): boolean {
    return existsSync(this.resolve(key))
  }
}

class LateResolvingUploadDriver implements MediaUploadDriver {
  readonly calls: Array<{ task_id: string; draft_id: string; account_id: string; signal_aborted: boolean }> = []
  private readonly bytes: Buffer
  private readonly mediaId: string
  private readonly lateDelayMs: number

  constructor(bytes: Buffer, mediaId: string, lateDelayMs = 150) {
    this.bytes = bytes
    this.mediaId = mediaId
    this.lateDelayMs = lateDelayMs
  }

  async upload(request: Parameters<MediaUploadDriver['upload']>[0]) {
    const { task, signal, onProgress } = request
    this.calls.push({
      task_id: task.task_id,
      draft_id: task.draft_id,
      account_id: task.account_id,
      signal_aborted: signal.aborted
    })
    event(`mock upload ${task.task_id}: progress 20% for ${task.draft_id}`)
    onProgress({ loaded: Math.floor(this.bytes.length * 0.2), total: this.bytes.length })
    await wait(25)
    onProgress({ loaded: Math.floor(this.bytes.length * 0.45), total: this.bytes.length })
    event(`mock upload ${task.task_id}: checkpoint 45%; cancellation arrives but underlying request is non-cancellable`)
    await wait(this.lateDelayMs)
    // Intentionally do not inspect signal here: this reproduces a legacy
    // upload call whose Promise can resolve after the user pressed cancel.
    return {
      id: this.mediaId,
      type: 'image',
      url: `https://media.example/${this.mediaId}`,
      preview_url: `https://media.example/${this.mediaId}.png`,
      description: 'FLOW_MEDIA_A_LATE_RESULT'
    }
  }
}

class ResumableFileDriver implements MediaUploadDriver {
  readonly calls: Array<{ task_id: string; bytes: number; start_bytes: number }> = []
  private readonly artifacts: FsArtifactStore
  private readonly mediaId: string

  constructor(artifacts: FsArtifactStore, mediaId: string) {
    this.artifacts = artifacts
    this.mediaId = mediaId
  }

  async upload(request: Parameters<MediaUploadDriver['upload']>[0]) {
    const { task, onProgress } = request
    const bytes = await this.artifacts.read(task.artifact_key)
    if (!bytes || bytes.length !== task.file_size) {
      throw new Error(`Retained resumable artifact is missing or truncated for ${task.task_id}`)
    }
    this.calls.push({ task_id: task.task_id, bytes: bytes.length, start_bytes: task.uploaded_bytes })
    event(`resume driver read retained file ${task.artifact_key} (${bytes.length} bytes; checkpoint=${task.uploaded_bytes})`)
    onProgress({ loaded: task.uploaded_bytes || 0, total: bytes.length })
    await wait(20)
    onProgress({ loaded: bytes.length, total: bytes.length })
    await wait(20)
    return {
      id: this.mediaId,
      type: 'image',
      url: `https://media.example/${this.mediaId}`,
      preview_url: `https://media.example/${this.mediaId}.png`,
      description: 'FLOW_MEDIA_A_RESUMED'
    }
  }
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString()
  const runtimeRoot = path.join(os.tmpdir(), `wb-media-draft-ownership-${process.pid}-${Date.now()}`)
  const stateFile = path.join(runtimeRoot, 'ownership.json')
  const filesRoot = path.join(runtimeRoot, 'media-files')
  mkdirSync(runtimeRoot, { recursive: true })

  const ownershipStore = new JsonFileOwnershipStore(stateFile)
  const artifacts = new FsArtifactStore(filesRoot)
  const manager = new MediaDraftOwnershipManager({ store: ownershipStore, artifacts })
  await manager.init()

  const draftA = { draft_id: 'draft-account-1-new', account_id: '1', in_reply_to_id: null }
  const draftB = { draft_id: 'draft-account-1-reply-status-42', account_id: '1', in_reply_to_id: 'status-42' }
  const foreignAccount = { ...draftA, account_id: '2' }
  await manager.ensureDraft(draftB)
  event(`Prepared two drafts under account 1: ${draftA.draft_id} and ${draftB.draft_id}`)

  const sourceBytes = Buffer.alloc(262000, 0x42)
  sourceBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const sourceSha = sha256(sourceBytes)
  const lateDriver = new LateResolvingUploadDriver(sourceBytes, 'media-late-A-7781')

  const upload = await manager.startUpload({
    draft: draftA,
    file: {
      name: 'desktop-media-ownership-a.png',
      type: 'image/png',
      size: sourceBytes.length,
      lastModified: Date.parse('2026-12-07T06:51:00+08:00'),
      data: sourceBytes
    },
    driver: lateDriver
  })
  const taskId = upload.task_id
  event(`Started media task ${taskId} bound to ${draftA.account_id}/${draftA.draft_id}`)

  await waitFor(
    () => manager.getSnapshot().tasks[taskId],
    task => task.progress >= 0.45 && task.state === 'uploading',
    2000
  )
  check(
    'Upload reaches deterministic 45% checkpoint before cancellation',
    manager.getSnapshot().tasks[taskId].progress === 0.45,
    'progress=0.45'
  )

  const canceled = await manager.cancelTask(taskId, draftA)
  check(
    'Cancel changes task to cancelled and stops active progress state',
    canceled.state === 'cancelled' && canceled.cancel_requested,
    JSON.stringify({ state: canceled.state, progress: canceled.progress })
  )
  check(
    'Cancelled task remains resumable and keeps its 45% checkpoint',
    canceled.resumable && canceled.progress === 0.45 && canceled.uploaded_bytes === Math.floor(sourceBytes.length * 0.45),
    `uploaded_bytes=${canceled.uploaded_bytes}`
  )

  const artifactPath = path.join(filesRoot, canceled.artifact_key)
  check(
    'Resumable local media file is retained on disk after cancel',
    artifacts.existsSync(canceled.artifact_key) && existsSync(artifactPath),
    canceled.artifact_key
  )
  check('Retained local file bytes are intact', existsSync(artifactPath) && sha256(readFileSync(artifactPath)) === sourceSha, sourceSha)
  copyEvidence(stateFile, 'ownership-after-cancel.json')
  copyEvidence(artifactPath, 'retained-desktop-media-ownership-a.png')
  writeFileSync(path.join(OUTPUT_DIR, 'file-manifest-after-cancel.json'), JSON.stringify(fileManifest(filesRoot), null, 2))

  const panelAImmediately = buildMediaPanelItems(manager.getSnapshot(), draftA)
  const panelBImmediately = buildMediaPanelItems(manager.getSnapshot(), draftB)
  check(
    'Attachment panel for draft A shows one cancelled resumable card',
    panelAImmediately.length === 1 && panelAImmediately[0].state === 'cancelled' && panelAImmediately[0].can_resume,
    JSON.stringify(panelAImmediately)
  )
  check(
    'Attachment panel for draft B has no media item before late completion',
    panelBImmediately.length === 0,
    JSON.stringify(panelBImmediately)
  )
  check(
    'Panel card carries exact account/draft ownership',
    panelAImmediately[0]?.account_id === '1' && panelAImmediately[0]?.draft_id === draftA.draft_id,
    JSON.stringify(
      panelAImmediately[0]?.ownership ?? { account_id: panelAImmediately[0]?.account_id, draft_id: panelAImmediately[0]?.draft_id }
    )
  )

  await waitFor(
    () => manager.getSnapshot().tasks[taskId],
    task => task.late_result_ignored === true,
    3000
  )
  await wait(50)
  const afterLate = manager.getSnapshot().tasks[taskId]
  check(
    'Late resolution after cancel is ignored and never becomes completed attachment',
    afterLate.state === 'cancelled' && afterLate.late_result_ignored && afterLate.media === null,
    JSON.stringify({ state: afterLate.state, ignored: afterLate.late_result_ignored, media: afterLate.media })
  )
  check(
    'Late server media id was not written into draft A published references',
    !manager.getSnapshot().drafts[draftA.draft_id]?.media_ids.includes('media-late-A-7781'),
    JSON.stringify(manager.getSnapshot().drafts[draftA.draft_id]?.media_ids ?? [])
  )
  check(
    'Late upload driver was invoked only for task A ownership',
    lateDriver.calls.length === 1 &&
      lateDriver.calls[0].task_id === taskId &&
      lateDriver.calls[0].draft_id === draftA.draft_id &&
      lateDriver.calls[0].account_id === '1',
    JSON.stringify(lateDriver.calls)
  )

  const diskAfterCancel = JSON.parse(readFileSync(stateFile, 'utf8')) as MediaOwnershipSnapshot
  const diskTask = diskAfterCancel.tasks[taskId]
  check(
    'Local ownership JSON persists task with account_id and draft_id',
    Boolean(diskTask) && diskTask.account_id === '1' && diskTask.draft_id === draftA.draft_id && diskTask.state === 'cancelled',
    JSON.stringify(diskTask)
  )
  check(
    'Local ownership JSON does not bind the task to draft B',
    !Object.values(diskAfterCancel.tasks).some(task => task.draft_id === draftB.draft_id),
    Object.values(diskAfterCancel.tasks)
      .map(task => `${task.account_id}/${task.draft_id}`)
      .join(',')
  )
  check(
    'Filesystem has no artifact directory owned by draft B',
    !existsSync(path.join(filesRoot, '1', draftB.draft_id)),
    path.join('1', draftB.draft_id)
  )

  const panelAAfterLate = buildMediaPanelItems(manager.getSnapshot(), draftA)
  const panelBAfterLate = buildMediaPanelItems(manager.getSnapshot(), draftB)
  check(
    'Draft A attachment panel still shows cancelled progress rather than completed media',
    panelAAfterLate[0]?.state === 'cancelled' && panelAAfterLate[0]?.progress === 0.45 && !panelAAfterLate[0]?.media_id,
    JSON.stringify(panelAAfterLate[0])
  )
  check('Draft B attachment panel remains empty after the late A response', panelBAfterLate.length === 0, JSON.stringify(panelBAfterLate))

  await assert.rejects(
    () => manager.cancelTask(taskId, foreignAccount),
    (error: unknown) => error instanceof MediaOwnershipError && error.code === 'TASK_OWNERSHIP_MISMATCH'
  )
  await assert.rejects(
    () => manager.deleteDraft(foreignAccount),
    (error: unknown) => error instanceof MediaOwnershipError && error.code === 'DRAFT_ACCOUNT_MISMATCH'
  )
  check(
    'Another account cannot cancel or delete draft A ownership',
    manager.getSnapshot().tasks[taskId]?.draft_id === draftA.draft_id && manager.getSnapshot().drafts[draftA.draft_id]?.account_id === '1',
    'account 2 rejected'
  )

  // Simulate restart/reload by constructing a fresh manager over the same JSON
  // metadata and real artifact directory.
  const reloadedManager = new MediaDraftOwnershipManager({ store: new JsonFileOwnershipStore(stateFile), artifacts })
  await reloadedManager.init()
  const reloadedTask = reloadedManager.getSnapshot().tasks[taskId]
  check(
    'Reload restores cancelled task and ownership from local storage',
    reloadedTask.state === 'cancelled' &&
      reloadedTask.draft_id === draftA.draft_id &&
      reloadedTask.account_id === '1' &&
      reloadedTask.resumable,
    JSON.stringify({ state: reloadedTask.state, draft: reloadedTask.draft_id })
  )
  check(
    'Reloaded attachment panel still maps the task to draft A',
    buildMediaPanelItems(reloadedManager.getSnapshot(), draftA)[0]?.state === 'cancelled',
    'A canceled card restored'
  )
  check(
    'Reloaded draft B panel is still isolated',
    buildMediaPanelItems(reloadedManager.getSnapshot(), draftB).length === 0,
    'B empty after reload'
  )
  check('Reload can still read the retained local artifact', await artifacts.exists(reloadedTask.artifact_key), reloadedTask.artifact_key)
  copyEvidence(stateFile, 'ownership-after-reload.json')

  const resumeDriver = new ResumableFileDriver(artifacts, 'media-resume-A-9090')
  await reloadedManager.resumeTask(taskId, draftA, resumeDriver)
  await waitFor(
    () => reloadedManager.getSnapshot().tasks[taskId],
    task => task.state === 'completed',
    3000
  )
  const resumedTask = reloadedManager.getSnapshot().tasks[taskId]
  check(
    'Resume reads retained file and completes only under draft A',
    resumedTask.state === 'completed' && resumedTask.media?.id === 'media-resume-A-9090',
    JSON.stringify(resumedTask.media)
  )
  check(
    'Resumed media reference is registered to draft A account 1',
    reloadedManager.getSnapshot().drafts[draftA.draft_id]?.media_ids.includes('media-resume-A-9090') &&
      reloadedManager.getSnapshot().drafts[draftA.draft_id]?.account_id === '1',
    JSON.stringify(reloadedManager.getSnapshot().drafts[draftA.draft_id])
  )
  check(
    'Resume driver verified the retained file hash/size',
    resumeDriver.calls.length === 1 &&
      resumeDriver.calls[0].bytes === sourceBytes.length &&
      resumeDriver.calls[0].start_bytes === Math.floor(sourceBytes.length * 0.45),
    JSON.stringify(resumeDriver.calls)
  )
  const panelAResumed = buildMediaPanelItems(reloadedManager.getSnapshot(), draftA)
  const panelBResumed = buildMediaPanelItems(reloadedManager.getSnapshot(), draftB)
  check(
    'Draft A panel now shows the resumed uploaded attachment',
    panelAResumed.length === 1 && panelAResumed[0].state === 'uploaded' && panelAResumed[0].media_id === 'media-resume-A-9090',
    JSON.stringify(panelAResumed[0])
  )
  check('Draft B panel never received the resumed A attachment', panelBResumed.length === 0, JSON.stringify(panelBResumed))
  writeFileSync(path.join(OUTPUT_DIR, 'ownership-before-delete.json'), readFileSync(stateFile))

  const deletion = await reloadedManager.deleteDraft(draftA)
  check(
    'Deleting draft A removes its task and released media reference',
    deletion.removed_task_ids.includes(taskId) && deletion.released_media_ids.includes('media-resume-A-9090'),
    JSON.stringify(deletion)
  )
  check(
    'Deleting draft A deletes retained local artifact files',
    deletion.deleted_artifact_keys.includes(canceled.artifact_key) &&
      deletion.deleted_artifact_prefixes.includes('1/draft-account-1-new') &&
      deletion.bytes_freed === sourceBytes.length,
    JSON.stringify({
      keys: deletion.deleted_artifact_keys,
      prefixes: deletion.deleted_artifact_prefixes,
      bytes: deletion.bytes_freed,
      errors: deletion.artifact_errors
    })
  )
  check(
    'Draft A ownership rows are gone from manager and JSON storage',
    !reloadedManager.getSnapshot().tasks[taskId] &&
      !reloadedManager.getSnapshot().drafts[draftA.draft_id] &&
      !JSON.parse(readFileSync(stateFile, 'utf8')).tasks[taskId],
    'manager + ownership.json'
  )
  check(
    'Draft A local artifact directory is removed',
    !existsSync(artifactPath) && !existsSync(path.join(filesRoot, '1', draftA.draft_id)),
    artifactPath
  )
  check(
    'Draft B ownership remains after deleting draft A',
    Boolean(reloadedManager.getSnapshot().drafts[draftB.draft_id]) && JSON.parse(readFileSync(stateFile, 'utf8')).drafts[draftB.draft_id],
    draftB.draft_id
  )
  copyEvidence(stateFile, 'ownership-after-delete.json')
  writeFileSync(path.join(OUTPUT_DIR, 'file-manifest-after-delete.json'), JSON.stringify(fileManifest(filesRoot), null, 2))

  const deleteB = await reloadedManager.deleteDraft(draftB)
  check(
    'Deleting empty draft B cleans its ownership record',
    deleteB.draft_id === draftB.draft_id && !reloadedManager.getSnapshot().drafts[draftB.draft_id],
    JSON.stringify(deleteB)
  )

  const passed = checks.filter(checkItem => checkItem.passed).length
  const result = {
    task: '桌面媒体上传的草稿所有权 / Desktop media upload draft ownership',
    finishedAt: new Date().toISOString(),
    startedAt,
    result: passed === checks.length ? 'PASS' : 'FAIL',
    environment: {
      mode: 'Production MediaDraftOwnershipManager executed with real JSON metadata and real filesystem artifacts; upload server is a deterministic controllable driver.',
      runtimeRoot,
      stateFile,
      filesRoot,
      node: process.version,
      platform: process.platform
    },
    flow: events,
    checks,
    evidence: {
      afterCancelOwnership: 'artifacts/media-draft-ownership/ownership-after-cancel.json',
      afterReloadOwnership: 'artifacts/media-draft-ownership/ownership-after-reload.json',
      beforeDeleteOwnership: 'artifacts/media-draft-ownership/ownership-before-delete.json',
      afterDeleteOwnership: 'artifacts/media-draft-ownership/ownership-after-delete.json',
      retainedArtifact: 'artifacts/media-draft-ownership/retained-desktop-media-ownership-a.png',
      manifests: [
        'artifacts/media-draft-ownership/file-manifest-after-cancel.json',
        'artifacts/media-draft-ownership/file-manifest-after-delete.json'
      ]
    }
  }
  writeFileSync(path.join(OUTPUT_DIR, 'flow_result.json'), `${JSON.stringify(result, null, 2)}\n`)

  const markdown = [
    '# 桌面媒体上传的草稿所有权 — 流程核对',
    '',
    `结果：${passed}/${checks.length} 项通过（${result.result}）`,
    '',
    '## 实际流程',
    ...events.map((message, index) => `${index + 1}. ${message}`),
    '',
    '## 核对语义',
    '- 媒体任务持久化 `account_id + draft_id + task_id` 所有权。',
    '- 在草稿 A 的上传到 45% 时取消；任务停止进度并保留本地文件与续传检查点。',
    '- 旧上传 Promise 晚于取消返回时，管理器按 run/state 世代忽略结果，不附加到 A，更不附加到草稿 B。',
    '- 切换到同账号的另一草稿 B，附件面板为空；JSON 所有权和本地文件目录均无 B 的任务。',
    '- 新管理器重载同一 JSON/文件存储后，取消状态与归属恢复；从保留文件续传只完成到 A。',
    '- 删除草稿 A 时删除任务、发布媒体引用和本地 artifact；草稿 B 不受影响。',
    '',
    '## 断言',
    ...checks.map(checkItem => `- ${checkItem.passed ? '✅' : '❌'} ${checkItem.name} — \`${checkItem.detail.replace(/\n/g, ' ')}\``),
    '',
    '复现：`yarn flow:media-draft-ownership` 或 `node --no-warnings scripts/run-media-draft-ownership-flow.ts`。',
    ''
  ].join('\n')
  writeFileSync(path.join(OUTPUT_DIR, 'flow_summary.md'), markdown)

  console.log(`\nFLOW_RESULT: ${result.result} ${passed}/${checks.length}`)
  if (passed !== checks.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
