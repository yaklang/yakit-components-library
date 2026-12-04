import { getReleasePlan } from '@changesets/get-release-plan'
import {
  affects,
  ancestor,
  api,
  managedBranch,
  isManagedBranch,
  isBatchStale,
  changedBuildJobs,
  checkScope,
  checkSupersededVersion,
  env,
  git,
  lines,
  legacyRun,
  manifestAt,
  names,
  out,
  planFile,
  read,
  record,
  runLink,
  save,
  scopeFile,
  selectArtifact,
  tagCommit,
  trustedPR,
} from './batch-state.mjs'

export const changes = (a, b) => lines(git('diff', '--name-only', a, b))
export async function pendingNotes() {
  return (await getReleasePlan(process.cwd())).changesets.filter((n) => n.releases.some((r) => r.type !== 'none'))
}
export function allocate({ notes, files, pending, refresh = false, buildChanged = false }) {
  const triggers = notes.filter((n) => files.includes('.changeset/' + n.id + '.md'))
  const held = new Set(pending.map((p) => p.name))
  const groups = new Map()
  const blocked = pending.filter(
    (p) => p.state.phase === 'published' && triggers.some((n) => n.releases.some((r) => r.name === p.name)),
  )
  for (const p of pending) {
    if (p.state.phase === 'published') continue
    if (!groups.has(p.state.run)) groups.set(p.state.run, [])
    groups.get(p.state.run).push(p)
  }
  const work = []
  for (const [run, items] of groups) {
    const frozen = items.map((p) => p.name)
    const rebuildable = items.every((p) => ['stale', 'building', 'rejected'].includes(p.state.phase))
    if (!rebuildable) {
      if (triggers.some((n) => n.releases.some((r) => frozen.includes(r.name)))) blocked.push(...items)
      continue
    }
    const beforePublish =
      items.every((p) => ['building', 'stale'].includes(p.state.phase)) &&
      items.length === items[0].batch.scope.length &&
      !Object.keys(items[0].batch.companions || {}).length
    const eligible = names.filter((n) => frozen.includes(n) || (beforePublish && !held.has(n)))
    const scoped = eligible.filter(
      (n) => frozen.includes(n) || notes.some((note) => note.releases.some((r) => r.name === n && r.type !== 'none')),
    )
    const relevant =
      buildChanged ||
      files.some((file) => scoped.some((n) => affects(file, n))) ||
      triggers.some((note) => note.releases.some((r) => scoped.includes(r.name) && r.type !== 'none'))
    // Reserve eligible entries even if this particular PR does not refresh the recovery branch.
    for (const n of scoped) held.add(n)
    if (relevant || refresh)
      work.push({
        kind: 'recovery',
        run,
        source: items[0].state.source,
        frozen,
        names: scoped,
        replacement: items.every((p) => p.state.phase === 'stale'),
      })
  }
  const regular = names.filter(
    (n) => !held.has(n) && notes.some((note) => note.releases.some((r) => r.name === n && r.type !== 'none')),
  )
  if (triggers.some((note) => note.releases.some((r) => regular.includes(r.name))) || work.length || refresh)
    work.push({ kind: 'version', names: regular, frozen: [] })
  if (blocked.length && !work.some((item) => item.names.length)) {
    const p = blocked[0]
    throw Error(
      (p.state.phase === 'published' ? '请先补齐上一版本 tag: ' : '先核对原运行的 npm 结果: ') +
        p.name +
        '@' +
        p.version +
        ' ' +
        runLink(p.state.run),
    )
  }
  return work
}

export async function ordinary(pr, refresh = false) {
  const files = pr ? changes(pr.merge_commit_sha + '^1', pr.merge_commit_sha) : []
  const pending = []
  // Another PR can merge while its workflow is still queued. Do not calculate
  // the next version from a stale merge before its whole batch has been recorded.
  const headBatch = git('ls-tree', 'HEAD', '--', planFile) && read(planFile)
  const merge = headBatch && git('log', '-1', '--first-parent', '--format=%H', 'HEAD', '--', planFile)
  for (const name of names) {
    const { version } = manifestAt('HEAD', name)
    if (tagCommit(name, version)) continue
    const state = record('HEAD', name, version) || legacyRun('HEAD', name, version)
    if (
      headBatch &&
      headBatch.scope.some((p) => p.name === name && p.version === version) &&
      (!state || (state.phase !== 'published' && state.source !== merge && ancestor(state.source, merge))) &&
      isBatchStale(headBatch, merge + '^1')
    ) {
      console.log('等待过期发布 PR 对应的运行登记整个批次：' + merge)
      return []
    }
    if (!state) continue
    const batch = git('ls-tree', state.source, '--', planFile)
      ? JSON.parse(git('show', state.source + ':' + planFile))
      : { scope: [{ name, version }] }
    pending.push({ name, version, state, batch })
  }
  return allocate({
    notes: await pendingNotes(),
    files,
    pending,
    refresh,
    buildChanged: pr && changedBuildJobs(pr.merge_commit_sha + '^1', pr.merge_commit_sha, files),
  })
}

export function sourceArtifact(run, id) {
  if (!/^[1-9]\d*$/.test(run) || (id && !/^[1-9]\d*$/.test(id))) throw Error('需要 Actions 数字 ID')
  const original = api('actions/runs/' + run)
  if (
    original.path !== '.github/workflows/publish.yml' ||
    original.repository.full_name !== env.GITHUB_REPOSITORY ||
    (original.event === 'push' ? original.head_branch !== 'main' : original.event !== 'pull_request_target') ||
    !ancestor(original.head_sha, 'origin/main')
  )
    throw Error('原运行必须来自本仓库合入 main 的发布工作流')
  const artifacts = api('actions/runs/' + run + '/artifacts?per_page=100', null, { pages: true }).flatMap(
    (p) => p.artifacts,
  )
  if (!id && artifacts.filter((a) => !a.expired && a.name.startsWith('yakit-ui-verification-' + run)).length > 1) {
    const sources = new Set([original.head_sha])
    for (const pr of original.pull_requests || []) {
      const merged = api('pulls/' + pr.number)
      if (trustedPR(merged)) sources.add(merged.merge_commit_sha)
    }
    const recorded = new Set()
    for (const sha of sources)
      for (const name of names) {
        if (!git('ls-tree', sha, '--', 'packages/' + name.split('/')[1] + '/package.json')) continue
        const s = record(sha, name, manifestAt(sha, name).version)
        if (s?.run === run && s.artifact !== '0') recorded.add(s.artifact)
      }
    if (recorded.size === 1) id = [...recorded][0]
  }
  return selectArtifact(artifacts, run, id)
}
// Keep the reviewed batch discoverable after its changesets have been consumed on main.
// A rerun of an older merge must never replace a newer batch or a possibly successful npm send.
export function registerStaleBatch(batch, sha, run) {
  const pending = []
  for (const { name, version } of batch.scope) {
    if (tagCommit(name, version) || manifestAt('origin/main', name).version !== version) continue
    checkSupersededVersion(batch, name, version)
    const state = record(sha, name, version)
    if (state?.source === sha && state.phase === 'stale') continue
    if (state && (state.source !== batch.source || !['stale', 'building', 'rejected'].includes(state.phase))) {
      if (ancestor(sha, state.source) || state.phase === 'published') continue
      throw Error('无法替代该包的发布记录，请先核对原运行：' + runLink(state.run))
    }
    pending.push({ name, version })
  }
  for (const { name, version } of pending) save(sha, name, version, 'stale', run)
}

async function route() {
  const event = read(env.GITHUB_EVENT_PATH)
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    if (env.GITHUB_REF !== 'refs/heads/main') throw Error('手动运行时请选择 main')
    if (event.inputs.operation === '创建或更新发布 PR') {
      out('mode', 'manual-pr')
      return
    }
    const artifact = sourceArtifact(event.inputs.source_run_id, event.inputs.verification_artifact_id)
    out('artifact', String(artifact.id))
    out('mode', 'restore')
    return
  }
  const pr = event.pull_request
  if (!pr.merged || pr.base.ref !== 'main' || !ancestor(pr.merge_commit_sha, 'origin/main'))
    throw Error('Expected a merged PR on main')
  if (trustedPR(pr)) {
    const batch = read(planFile)
    const approvals = api('commits/' + pr.head.sha + '/statuses?per_page=100', null, { pages: true }).flat()
    if (
      !approvals.some(
        (s) =>
          s.context === 'yakit-reviewed-batch' &&
          s.state === 'success' &&
          s.creator?.login === 'github-actions[bot]' &&
          s.description === pr.head.ref,
      )
    )
      throw Error('发布 PR 的最终提交缺少生成工作流记录')
    if (
      git('rev-parse', 'HEAD') !== pr.merge_commit_sha ||
      managedBranch(batch.kind, batch.originalRun) !== pr.head.ref ||
      !ancestor(batch.base, pr.merge_commit_sha + '^1') ||
      api('contents/' + planFile + '?ref=' + pr.head.sha).sha !== git('rev-parse', 'HEAD:' + planFile) ||
      !changes(pr.merge_commit_sha + '^1', pr.merge_commit_sha).includes(planFile)
    )
      throw Error('发布 PR 身份或合并清单不一致')
    checkScope(batch.scope, 'HEAD')
    if (JSON.stringify(read(scopeFile)) !== JSON.stringify(batch.scope)) throw Error('发布范围不一致')
    if (isBatchStale(batch, pr.merge_commit_sha + '^1')) {
      registerStaleBatch(batch, pr.merge_commit_sha, env.GITHUB_RUN_ID)
      out('mode', 'stale')
      return
    }
    const previous = batch.scope
      .map((p) => record(pr.merge_commit_sha, p.name, p.version))
      .find((s) => s?.source === pr.merge_commit_sha && s.run !== env.GITHUB_RUN_ID)
    if (previous) console.log('重复合并事件；正式运行 ' + runLink(previous.run))
    out('mode', previous ? 'noop' : 'build')
  } else {
    if (isManagedBranch(pr.head.ref) && pr.head.repo?.full_name === env.GITHUB_REPOSITORY)
      throw Error('发布分支作者不符')
    const work = await ordinary(pr)
    out('mode', work.length ? 'manage' : 'noop')
  }
}
if (import.meta.filename === process.argv[1]) await route()
