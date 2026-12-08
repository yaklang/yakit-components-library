import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { ancestor, recordedPRs, sourcePRs, api, env, git, planFile, record, tagCommit } from './batch-state.mjs'
import { evidence, verified } from './prepare-batch.mjs'
import { checkedFile } from './storybook-release.mjs'

export function packageNotes(prs) {
  return prs.map((pr) => '- #' + pr.number + ' ' + pr.title).join('\n')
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
function readBatch(sha) {
  return git('ls-tree', '--name-only', sha, '--', planFile) === planFile
    ? JSON.parse(git('show', sha + ':' + planFile))
    : null
}

function companionRelease(name, version, sha, batch) {
  // Each recovery points to the batch it replaces. Follow those links even if
  // main has since released a newer version of the companion package.
  while (batch?.source && batch.companions?.[name] === version) {
    const previous = batch.source
    if (previous === sha || !ancestor(previous, sha)) break
    sha = previous
    batch = readBatch(sha)
    if (batch?.scope.some((p) => p.name === name && p.version === version)) return { name, version, sha, batch }
  }
  throw Error('找不到同批包的原始发布记录：' + name + '@' + version)
}

function releaseMetadata({ name, version, sha, batch }) {
  const tag = name + '@' + version
  const tagged = tagCommit(name, version)
  if (tagged && tagged !== sha) throw Error('同版本 tag 指向不同提交：' + tag)
  if (!tagged) {
    const state = record(sha, name, version)
    if (state?.phase !== 'published' || state.source !== sha) throw Error('缺少该包的 npm 成功记录：' + tag)
  }
  const detail = batch?.details[name]
  const body = detail && packageNotes(sourcePRs(detail.changesets ?? [], batch.base, recordedPRs(sha, name, detail)))
  return { name, version, tag, sha, body }
}

function reconcile({ name, version, tag, sha, body }) {
  execFileSync(process.execPath, ['scripts/release/reconcile-github-metadata.mjs'], {
    stdio: 'inherit',
    env: {
      ...env,
      RELEASE_REPOSITORY: env.GITHUB_REPOSITORY,
      RELEASE_TAG: tag,
      RELEASE_COMMIT: sha,
      PACKAGE_NAME: name,
      PACKAGE_VERSION: version,
      RELEASE_NOTES: body,
    },
  })
}

export async function finishReleasePages(entry, sha, file, zip, ensurePage = reconcile, attachZip = attach) {
  const batch = readBatch(sha)
  const finishPage = async (release) => {
    const metadata = releaseMetadata(release)
    await ensurePage(metadata)
    await attachZip(metadata.tag, file, zip, sha)
  }
  await finishPage({ name: entry.name, version: entry.version, sha, batch })
  for (const [name, version] of Object.entries(batch?.companions || {}))
    await finishPage(companionRelease(name, version, sha, batch))
}

async function finish() {
  const m = await evidence()
  const entry = m.releases.find((p) => p.name === env.PACKAGE_NAME)
  const zip = m.offlineStorybook
  const file = await checkedFile(verified, zip.filename, zip.sha256)
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await finishReleasePages(entry, m.workflowCommitSha, file, zip)
      return
    } catch (error) {
      if (attempt === 3) throw error
      console.warn(error.message)
      await delay(3000)
    }
  }
}
if (import.meta.filename === process.argv[1]) await finish()
