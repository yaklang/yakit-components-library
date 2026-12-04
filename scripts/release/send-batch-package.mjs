import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { env, manifestAt, record, save, tagCommit } from './batch-state.mjs'
import { evidence, verified } from './prepare-batch.mjs'
import { checkedFile } from './storybook-release.mjs'

export function outcome(result) {
  if (result.status === 0) return 'published'
  const log = (result.stderr || '') + '\n' + (result.stdout || '')
  if (
    /npm (?:error|ERR!) code (?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED)\b/i.test(log) &&
    /PUT https:\/\/registry\.npmjs\.org\//i.test(log) &&
    !/responded|previously published/i.test(log)
  )
    return 'rejected'
  if (/cannot publish over|previously published|EPUBLISHCONFLICT|version.*already exists/i.test(log)) return 'sending'
  if (/\bnpm (?:error|ERR!) code (?:E401|E403|ENEEDAUTH|EOTP)\b/i.test(log) || result.error?.code === 'ENOENT')
    return 'rejected'
  return 'sending'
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
  if (
    state &&
    ['building', 'rejected'].includes(state.phase) &&
    manifestAt('origin/main', name).version !== entry.version
  )
    throw Error('禁止旧版本覆盖 npm latest')
  await sendOnce(entry, state?.phase, {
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
