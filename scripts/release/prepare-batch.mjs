import {
  api,
  anchor,
  ancestor,
  directory,
  legacyRun,
  isManagedBranch,
  checkScope,
  checkSupersededVersion,
  env,
  git,
  ICONS,
  manifestAt,
  out,
  planFile,
  read,
  record,
  runLink,
  save,
  scopeFile,
  tagCommit,
  UI,
} from './batch-state.mjs'
import { validateVerificationManifest } from './verification-manifest.mjs'
import { findPackageTarball } from './verify-pack-directory.mjs'
import { checkedFile } from './storybook-release.mjs'

export const verified = '.release/verified'
export async function evidence() {
  const m = read(verified + '/verification-manifest.json')
  if (!ancestor(m.workflowCommitSha, 'origin/main')) throw Error('Evidence source is outside main')
  const tarballPaths = Object.fromEntries(
    await Promise.all(m.releaseSet.map(async (n) => [n, await findPackageTarball(verified, n)])),
  )
  await validateVerificationManifest(m, {
    evidenceDirectory: verified,
    repository: env.GITHUB_REPOSITORY,
    workflowCommitSha: m.workflowCommitSha,
    sourceRef: 'refs/heads/main',
    runId: env.SOURCE_RUN,
    expectedPackages: m.releaseSet,
    tarballPaths,
    requirePublicationOutbox: true,
  })
  await checkedFile(verified, m.offlineStorybook.filename, m.offlineStorybook.sha256)
  return m
}
export function previousGate(name, previous, ref, required = false) {
  let refToInspect = ref
  let version = previous
  while (version && !tagCommit(name, version)) {
    const old = record(refToInspect, name, version) || legacyRun(refToInspect, name, version)
    if (old) throw Error('缺少上一版本 tag ' + name + '@' + version + '；' + runLink(old.run))
    const first = anchor(refToInspect, name, version)
    if (required || /^(?:Version Packages|恢复发布|替代发布计划)/i.test(git('show', '-s', '--format=%s', first)))
      throw Error('缺少 ' + name + '@' + version + ' 的 tag 和可核实的正式运行记录：' + first)
    if (!git('rev-list', '--parents', '-1', first).includes(' ')) return
    refToInspect = first + '^1'
    if (!git('ls-tree', refToInspect, '--', directory(name) + '/package.json')) return
    version = manifestAt(refToInspect, name).version
  }
}
async function prepare() {
  const restoring = env.MODE === 'restore'
  let sha,
    scope,
    batch,
    artifact = env.ARTIFACT || '',
    run = env.SOURCE_RUN
  if (restoring) {
    const m = await evidence()
    sha = m.workflowCommitSha
    scope = m.releases.map(({ name, version }) => ({ name, version }))
    const original = api('actions/runs/' + run)
    if (original.event === 'push' && original.head_sha !== sha) throw Error('旧发布运行与产物提交不符')
    if (original.event !== 'push') {
      const prs = api('commits/' + sha + '/pulls')
      if (
        !prs.some(
          (pr) =>
            isManagedBranch(pr.head.ref) &&
            pr.head.repo?.full_name === env.GITHUB_REPOSITORY &&
            pr.base.ref === 'main' &&
            pr.merged_at &&
            pr.merge_commit_sha === sha &&
            pr.user.login === 'github-actions[bot]',
        )
      )
        throw Error('原产物缺少正式发布 PR')
    }
  } else {
    sha = git('rev-parse', 'HEAD')
    scope = read(scopeFile)
    batch = read(planFile)
  }
  checkScope(scope, sha)
  const expected = git('ls-tree', sha, '--', scopeFile) && JSON.parse(git('show', sha + ':' + scopeFile))
  if (
    expected &&
    (expected.length !== scope.length ||
      !scope.every((p) => expected.some((x) => x.name === p.name && x.version === p.version)))
  )
    throw Error('验证产物与合并提交发布范围不一致')
  // A later recovery can replace only one member of a partial batch. The successful
  // sibling must still be able to finish metadata from its own original tarball.
  if (restoring) {
    scope = scope.filter(({ name, version }) => {
      const state = record(sha, name, version)
      if (!state || state.source === sha) return true
      if (!ancestor(sha, state.source)) throw Error('冲突的发布记录: ' + runLink(state.run))
      console.log('已有后续恢复运行 ' + runLink(state.run) + ' 处理 ' + name + '@' + version)
      return false
    })
    if (!scope.length) throw Error('所有目标包都已转入后续恢复运行')
  }
  out('scope', scope)
  out('source', sha)
  const states = scope.map((p) => record(sha, p.name, p.version))
  if (!restoring) {
    const prior = states.find((s) => s?.run === run && s.artifact !== '0')
    if (prior) artifact = prior.artifact
    else if (Number(env.GITHUB_RUN_ATTEMPT) > 1) {
      const retained = api('actions/runs/' + run + '/artifacts?per_page=100', null, { pages: true }).flatMap(
        (a) => a.artifacts,
      )
      const verified = retained.filter((a) => !a.expired && a.name.startsWith('yakit-ui-verification-' + run + '-'))
      if (verified.length === 1) artifact = String(verified[0].id)
      if (verified.length > 1) throw Error('多个验证产物，请从 Run workflow 指定验证产物 ID')
    }
  }
  for (const [i, { name, version }] of scope.entries()) {
    if (!restoring) checkSupersededVersion(batch, name, version)
    const state = states[i]
    if (
      state &&
      state.source !== sha &&
      (restoring || batch?.source !== state.source || !['stale', 'building', 'rejected'].includes(state.phase))
    )
      throw Error('该版本已有其他发布记录，请使用 ' + runLink(state.run))
    if (restoring && state && (state.run !== run || (state.artifact !== '0' && state.artifact !== artifact)))
      throw Error('所选产物与当前版本的发布记录不符')
    if (!tagCommit(name, version) && manifestAt('origin/main', name).version !== version)
      throw Error('该版本已由更新的 main 版本取代')
  }
  for (const [i, { name, version }] of scope.entries()) {
    const state = states[i]
    if (!restoring && (!state || state.source !== sha)) save(sha, name, version, 'building', run)
  }
  if (batch)
    for (const p of scope) {
      const previous = batch.details[p.name].previous
      if (previous && !tagCommit(p.name, previous)) {
        const introduction = anchor(sha, p.name, p.version)
        previousGate(p.name, previous, introduction + '^1')
      }
    }
  if (scope.some((p) => p.name === UI) && !scope.some((p) => p.name === ICONS)) {
    const version = manifestAt(sha, ICONS).version
    previousGate(ICONS, version, sha, true)
  }
  for (const [key, name] of [
    ['icons', ICONS],
    ['ui', UI],
  ]) {
    const index = scope.findIndex((p) => p.name === name)
    const tag = index < 0 ? null : tagCommit(name, scope[index].version)
    if (tag && tag !== sha) throw Error('同版本 tag 指向不同发布提交: ' + name)
    const done = index >= 0 && (Boolean(tag) || states[index]?.phase === 'published')
    out(key, String(index >= 0))
    out('done-' + key, String(done))
  }
  out('artifact', artifact)
  out('build', String(!artifact))
}
if (process.argv[1] === import.meta.filename) await prepare()
