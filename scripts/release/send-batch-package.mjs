import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { env, manifestAt, record, save, tagCommit } from './batch-state.mjs'
import { evidence, verified } from './prepare-batch.mjs'
import { checkedFile } from './storybook-release.mjs'

const rejectedPublishCodes = new Set([
  // Registry refusal. A version conflict may use the same status and is handled first.
  'E400',
  'E401',
  'E403',
  'E404',
  'E405',
  'E413',
  'E415',
  'E422',
  'E429',
  // Authentication and package validation failures before npm can publish.
  'ENEEDAUTH',
  'EOTP',
  'EPRIVATE',
  'EUNSCOPED',
  'EBADSEMVER',
  'EINVALIDPACKAGENAME',
  'EJSONPARSE',
])

export function outcome(result) {
  if (result.status === 0) return 'published'
  if (result.error?.code === 'ENOENT') return 'rejected'
  if (result.status == null) return 'sending'
  const log = (result.stderr || '') + '\n' + (result.stdout || '')
  const code = /^npm (?:error|ERR!) code (\w+)\s*$/im.exec(log)?.[1]?.toUpperCase()
  if (/cannot publish over|previously published|EPUBLISHCONFLICT|version.*already exists/i.test(log)) return 'sending'
  if (
    ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code) &&
    /PUT https:\/\/registry\.npmjs\.org\//i.test(log) &&
    !/responded/i.test(log)
  )
    return 'rejected'
  return rejectedPublishCodes.has(code) ? 'rejected' : 'sending'
}
export async function confirm(entry, { fetcher = fetch, sleep = delay, attempts = 6 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    let metadata
    try {
      const response = await fetcher(
        'https://registry.npmjs.org/' + encodeURIComponent(entry.name) + '/' + entry.version,
        { signal: AbortSignal.timeout(8000) },
      )
      if (response.ok) metadata = await response.json()
    } catch (error) {
      console.warn('npm 暂时不可查询:', error.message)
    }
    if (metadata) {
      if (
        metadata.name !== entry.name ||
        metadata.version !== entry.version ||
        metadata.dist?.integrity !== entry.tarball.integrity
      )
        throw Error('npm 上同版本的内容与已验证产物不一致: ' + entry.identity)
      return
    }
    if (attempt + 1 < attempts) await sleep(5000)
  }
  throw Error('npm 发布结果仍未知，请维护者核实 ' + entry.identity + '；本次未重复发送')
}
// Job 146424997051 received ENEEDAUTH before publication; the subsequent status
// write returned 502. Only that immutable status may be retried after a registry
// 404. sendOnce records a new status ID before it can attempt another publish.
export async function resumePhase(entry, state, eventName, fetcher = fetch) {
  if (
    eventName !== 'workflow_dispatch' ||
    entry.identity !== '@yakit-libs/yakit-ui@0.3.0' ||
    state?.phase !== 'sending' ||
    state.statusId !== 60827286892 ||
    state.run !== '47756930493' ||
    state.artifact !== '16032419494' ||
    state.source !== 'eb1350d325a7f5a011d411312c03b356cfce7a50'
  )
    return state?.phase
  const response = await fetcher('https://registry.npmjs.org/@yakit-libs%2fyakit-ui/0.3.0', {
    signal: AbortSignal.timeout(8000),
  })
  if (response.status === 404) return 'rejected'
  if (!response.ok) throw Error('无法核对 UI 0.3.0 的 npm 状态：HTTP ' + response.status)
  return 'sending'
}

async function send() {
  const m = await evidence()
  const name = env.PACKAGE_NAME
  const entry = m.releases.find((p) => p.name === name)
  if (!entry) throw Error('Package not present in verified batch')
  const sha = m.workflowCommitSha
  const run = m.runId
  const id = env.ARTIFACT
  const state = record(sha, name, entry.version)
  if (state && (state.source !== sha || state.run !== run || (state.artifact !== '0' && state.artifact !== id)))
    throw Error('产物已被另一批发布替代')
  const tag = tagCommit(name, entry.version)
  if (tag && tag !== sha) throw Error('同版本 tag 指向不同提交')
  if (tag) return
  const file = await checkedFile(verified, entry.tarball.filename, entry.tarball.sha256)
  const publish = () => {
    const result = spawnSync(
      'npm',
      [
        'publish',
        file,
        '--ignore-scripts',
        '--access',
        'public',
        '--tag',
        'latest',
        '--registry=https://registry.npmjs.org',
        '--fetch-retries=0',
      ],
      { encoding: 'utf8' },
    )
    process.stdout.write(result.stdout || '')
    process.stderr.write(result.stderr || '')
    return result
  }
  const phase = await resumePhase(entry, state, env.GITHUB_EVENT_NAME)
  if (['building', 'rejected'].includes(phase) && manifestAt('origin/main', name).version !== entry.version)
    throw Error('禁止旧版本覆盖 npm latest')
  await sendOnce(entry, phase, {
    publish,
    persist: (phase) => save(sha, name, entry.version, phase, run, id),
    reconcile: confirm,
  })
}

export async function sendOnce(entry, phase, { publish, persist, reconcile }) {
  if (phase === 'published') return
  if (!phase || phase === 'sending') {
    // The previous request may have reached npm even when the registry still returns 404.
    await reconcile(entry)
  } else {
    if (!['building', 'rejected'].includes(phase)) throw Error('Unknown publication phase')
    persist('sending')
    const result = publish()
    const next = outcome(result)
    if (next === 'rejected') {
      persist(next)
      throw Error('npm 明确拒绝 ' + entry.identity + '；修复后可重试原产物')
    }
    if (next === 'sending') await reconcile(entry)
  }
  persist('published')
}
if (import.meta.filename === process.argv[1]) await send()
