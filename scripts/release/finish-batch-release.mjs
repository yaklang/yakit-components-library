import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ancestor,
  anchor,
  manifestAt,
  sourcePRs,
  api,
  directory,
  env,
  git,
  planFile,
  record,
  tagCommit,
} from './batch-state.mjs'
import { evidence, verified } from './prepare-batch.mjs'
import { checkedFile } from './storybook-release.mjs'

export function packageNotes(detail) {
  const prs = [...new Map(detail.prs.map((p) => [p.number, p])).values()]
  return [detail.notes, prs.length && '### 相关 PR\n\n' + prs.map((p) => '- #' + p.number + ' ' + p.title).join('\n')]
    .filter(Boolean)
    .join('\n\n')
}
const assets = {
  get: (tag) => api('releases/tags/' + encodeURIComponent(tag)).assets,
  upload: (tag, file, source) =>
    execFileSync(
      'gh',
      ['release', 'upload', tag, file + '#yakit-docs:' + source, '--repo', env.GITHUB_REPOSITORY, '--clobber'],
      { stdio: 'inherit' },
    ),
  remove: (id) =>
    execFileSync('gh', ['api', '--method', 'DELETE', 'repos/' + env.GITHUB_REPOSITORY + '/releases/assets/' + id]),
  ancestor,
}
export async function attach(tag, file, zip, source, service = assets) {
  const before = service.get(tag)
  const alreadyUpdated = before.some(
    (a) =>
      /^storybook-ui-/.test(a.name) &&
      /^yakit-docs:[a-f0-9]{40}$/.test(a.label || '') &&
      a.label !== 'yakit-docs:' + source &&
      service.ancestor(source, a.label.slice(11)),
  )
  if (alreadyUpdated) return
  const asset = before.find((a) => a.name === zip.filename)
  if (asset?.digest !== 'sha256:' + zip.sha256) {
    service.upload(tag, file, source)
    if (!service.get(tag).some((a) => a.name === zip.filename && a.digest === 'sha256:' + zip.sha256))
      throw Error('GitHub Release ZIP 摘要不一致')
  }
  for (const old of before.filter(
    (a) => /^storybook-ui-[\d.]+-icons-[\d.]+\.zip$/.test(a.name) && a.name !== zip.filename,
  ))
    service.remove(old.id)
}
async function finish() {
  const m = await evidence()
  const entry = m.releases.find((p) => p.name === env.PACKAGE_NAME)
  const sha = m.workflowCommitSha
  const tag = entry.identity
  const state = record(sha, entry.name, entry.version)
  if (tagCommit(entry.name, entry.version) !== sha && (state?.phase !== 'published' || state.source !== sha))
    throw Error('缺少该包的 npm 成功记录')
  const zip = m.offlineStorybook
  const file = await checkedFile(verified, zip.filename, zip.sha256)
  const hasBatch = git('ls-tree', '--name-only', sha, '--', planFile) === planFile
  const batch = hasBatch ? JSON.parse(git('show', sha + ':' + planFile)) : null
  const legacyNotes = () =>
    git('show', sha + ':' + directory(entry.name) + '/CHANGELOG.md')
      .split(/^## /m)
      .find((s) => s.startsWith(entry.version + '\n'))
      ?.slice(entry.version.length)
      .trim()
  if (batch) batch.details[entry.name].prs = sourcePRs(entry.name, batch.base, sha, batch.details[entry.name].prs)
  let detail = batch?.details[entry.name]
  if (!detail) {
    const first = anchor(sha, entry.name, entry.version)
    const parent = first + '^1'
    const old =
      git('rev-list', '--parents', '-1', first).includes(' ') &&
      git('ls-tree', parent, '--', directory(entry.name) + '/package.json')
    const base = old && tagCommit(entry.name, manifestAt(parent, entry.name).version)
    detail = { notes: legacyNotes(), prs: sourcePRs(entry.name, base, sha) }
  }
  const notes = packageNotes(detail)
  if (!notes) throw Error('缺少该版本的发布说明')
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      execFileSync(process.execPath, ['scripts/release/reconcile-github-metadata.mjs'], {
        stdio: 'inherit',
        env: {
          ...env,
          RELEASE_REPOSITORY: env.GITHUB_REPOSITORY,
          RELEASE_TAG: tag,
          RELEASE_COMMIT: sha,
          PACKAGE_NAME: entry.name,
          PACKAGE_VERSION: entry.version,
          RELEASE_NOTES: notes,
        },
      })
      await attach(tag, file, zip, sha)
      for (const [name, version] of Object.entries(batch?.companions || {}))
        await attach(name + '@' + version, file, zip, sha)
      return
    } catch (error) {
      if (attempt === 3) throw error
      console.warn(error.message)
      await delay(3000)
    }
  }
}
if (import.meta.filename === process.argv[1]) await finish()
