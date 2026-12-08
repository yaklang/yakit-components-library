import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { ICONS, UI } from './storybook-release.mjs'
import { stableVersion } from './stable-version.mjs'

export { ICONS, UI }
export const names = [ICONS, UI]
export const branches = { version: 'changeset-release/main', recovery: 'changeset-recovery/main' }
export const managedBranch = (kind, run) => (kind === 'recovery' ? branches.recovery + '-' + run : branches.version)
export const isManagedBranch = (branch) => branch === branches.version || /^changeset-recovery\/main-\d+$/.test(branch)
export const planFile = '.changeset/release-batch.json'
export const scopeFile = '.changeset/release-plan.json'
export const env = process.env
export const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
export const lines = (s) => s.split('\n').filter(Boolean)
export const out = (key, value) =>
  appendFileSync(env.GITHUB_OUTPUT, key + '=' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n')
export const directory = (name) => 'packages/' + name.split('/')[1]
export const manifestAt = (ref, name) => JSON.parse(git('show', ref + ':' + directory(name) + '/package.json'))
export const runLink = (id) => env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/actions/runs/' + id
export function ancestor(older, newer) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', older, newer])
  if (![0, 1].includes(result.status)) throw Error('Cannot compare release revisions')
  return result.status === 0
}
export function tagCommit(name, version) {
  const result = spawnSync(
    'git',
    ['rev-parse', '--verify', '--quiet', 'refs/tags/' + name + '@' + version + '^{commit}'],
    { encoding: 'utf8' },
  )
  if (result.status === 1) return null
  if (result.status !== 0) throw Error('Cannot read release tags')
  return result.stdout.trim()
}
export function anchor(ref, name, version) {
  if (!names.includes(name) || !stableVersion.test(version) || manifestAt(ref, name).version !== version)
    throw Error('Unexpected package version at ' + ref + ' for ' + name + '@' + version)
  const file = directory(name) + '/package.json'
  // Ignore formatting-only edits and identify the merge which actually changed the version.
  const history = lines(git('log', '--first-parent', '--format=%H', ref, '--', file))
  for (const sha of history) {
    if (
      !git('rev-list', '--parents', '-1', sha).includes(' ') ||
      !git('ls-tree', sha + '^1', '--', file) ||
      manifestAt(sha + '^1', name).version !== version
    )
      return sha
  }
  throw Error('Cannot locate version commit for ' + name + '@' + version)
}
export function api(endpoint, body, { pages = false } = {}) {
  const args = ['api', 'repos/' + env.GITHUB_REPOSITORY + '/' + endpoint]
  if (pages) args.push('--paginate', '--slurp')
  if (body) args.push('--method', 'POST', '--input', '-')
  return JSON.parse(
    execFileSync('gh', args, { encoding: 'utf8', input: body && JSON.stringify(body), maxBuffer: 32 * 1024 * 1024 }),
  )
}
const context = (name, version) => 'yakit-publish/' + name.split('/')[1] + '@' + version
export function record(ref, name, version) {
  const sha = anchor(ref, name, version)
  const row = api('commits/' + sha + '/statuses?per_page=100', null, { pages: true })
    .flat()
    .find((s) => s.context === context(name, version) && s.creator?.login === 'github-actions[bot]')
  if (!row) return null
  const [phase, run, artifact, source] = row.description.split(' ')
  if (
    !['stale', 'building', 'sending', 'rejected', 'published'].includes(phase) ||
    !/^\d+$/.test(run) ||
    !/^\d+$/.test(artifact) ||
    !/^[0-9a-f]{40}$/.test(source)
  )
    throw Error('Invalid publication record at ' + row.target_url)
  return { phase, run, artifact, source, statusId: row.id }
}
// Historical push workflows predate per-version status records. Only a run that actually
// entered packing/publishing is a formal predecessor; version-PR and unrelated jobs do not count.
export function legacyRun(ref, name, version) {
  const sha = anchor(ref, name, version)
  const runs = api(
    'actions/workflows/publish.yml/runs?branch=main&event=push&head_sha=' + sha + '&per_page=100',
    null,
    { pages: true },
  ).flatMap((p) => p.workflow_runs)
  for (const run of runs) {
    const jobs = api('actions/runs/' + run.id + '/jobs?filter=all&per_page=100', null, { pages: true }).flatMap(
      (p) => p.jobs,
    )
    if (jobs.some((j) => ['build-and-pack', 'verify-pack', 'publish'].includes(j.name) && j.conclusion !== 'skipped'))
      return { phase: 'sending', source: sha, run: String(run.id), artifact: '0' }
  }
  return null
}
export function save(ref, name, version, phase, run, artifact = '0') {
  const sha = anchor(ref, name, version)
  api('statuses/' + sha, {
    state: phase === 'published' ? 'success' : phase === 'rejected' ? 'failure' : 'pending',
    context: context(name, version),
    description: [phase, run, artifact, ref].join(' '),
    target_url: runLink(run),
  })
}
export function checkSupersededVersion(batch, name, target) {
  if (!batch?.source) return
  const original = JSON.parse(git('show', batch.source + ':' + planFile)).scope.find((p) => p.name === name)
  if (!original || original.version === target) return
  const state = record(batch.source, name, original.version)
  if (
    tagCommit(name, original.version) ||
    !state ||
    state.source !== batch.source ||
    !['building', 'stale', 'rejected'].includes(state.phase)
  ) {
    throw Error('无法确认旧目标版本仍未发布：' + name + '@' + original.version)
  }
}
export function trustedPR(pr) {
  return (
    pr.merged_at &&
    pr.base.ref === 'main' &&
    pr.head.repo?.full_name === env.GITHUB_REPOSITORY &&
    pr.user.login === 'github-actions[bot]' &&
    isManagedBranch(pr.head.ref)
  )
}
// The commit-to-PR endpoint can also return unrelated or still-open PRs.
function mergedPRsForCommit(sha) {
  return api('commits/' + sha + '/pulls?per_page=100', null, { pages: true })
    .flat()
    .filter((pr) => pr.merged_at && pr.base.ref === 'main' && pr.base.repo.full_name === env.GITHUB_REPOSITORY)
}

export function pushedPR(sha) {
  const matches = mergedPRsForCommit(sha).filter((pr) => pr.merge_commit_sha === sha)
  if (matches.length > 1) throw Error('无法唯一确定推送对应的合并 PR：' + sha)
  return matches[0]
}

export function releaseRunSource(run) {
  if (run.path !== '.github/workflows/publish.yml' || run.repository.full_name !== env.GITHUB_REPOSITORY)
    throw Error('原运行必须来自本仓库的发布工作流')
  let source
  if (run.event === 'push' && run.head_branch === 'main') source = run.head_sha
  if (run.event === 'pull_request_target') {
    // A squash merge leaves the old run's PR head outside main. Bind it to the
    // reviewed bot PR, then use the merge commit to verify the artifact.
    const matches = mergedPRsForCommit(run.head_sha).filter(
      (pr) =>
        trustedPR(pr) &&
        pr.head.ref === run.head_branch &&
        (pr.head.sha === run.head_sha || pr.merge_commit_sha === run.head_sha),
    )
    if (matches.length === 1) source = matches[0].merge_commit_sha
  }
  if (!source || !ancestor(source, 'origin/main')) throw Error('无法核实原运行在 main 上的发布提交')
  return source
}

// Inputs shared by build-and-test and verify-artifacts, including helpers those jobs import.
// Keep npm sending and GitHub finalization outside this list: their repairs reuse the verified package.
const sharedBuildFiles = new Set([
  '.changeset/config.json',
  '.changeset/pre.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  ...[
    'changeset-release-scope',
    'check-release-deferral',
    'check-release-state',
    'check-workspace-boundary',
    'compatibility-baseline',
    'durable-release-state',
    'emit-release-identity',
    'impact-probes',
    'prepare-verification-artifact',
    'publication-consumer',
    'record-verification-gate',
    'release-deferrals',
    'removed-ui-runtime-scan',
    'stable-version',
    'storybook-release',
    'verification-manifest',
  ].map((name) => 'scripts/release/' + name + '.mjs'),
])

export function affects(file, name) {
  return (
    file.startsWith(directory(name) + '/') ||
    sharedBuildFiles.has(file) ||
    /^(?:storybook\/|test\/(?:auto-import|icons|release)\/|scripts\/(?:icons|build|ci)\/|patches\/|scripts\/release\/(?:build|verify|release-impact)|tsconfig[^/]*\.json$)/.test(
      file,
    )
  )
}
export function checkScope(scope, ref) {
  if (
    !Array.isArray(scope) ||
    !scope.length ||
    scope.length > names.length ||
    new Set(scope.map((x) => x.name)).size !== scope.length
  )
    throw Error('Invalid release scope')
  for (const { name, version } of scope) anchor(ref, name, version)
}
export function selectArtifact(artifacts, run, id) {
  const candidates = artifacts.filter(
    (a) => new RegExp('^yakit-ui-verification-' + run + '(?:-[0-9]+)?$').test(a.name) && (!id || String(a.id) === id),
  )
  const live = candidates.filter((a) => !a.expired)
  if (live.length !== 1)
    throw Error(
      live.length
        ? '多个验证产物，请填写 verification_artifact_id: ' + live.map((a) => a.id).join(', ')
        : candidates.length
          ? '验证产物已过期'
          : '验证产物未生成或已删除',
    )
  if (!/^sha256:[0-9a-f]{64}$/.test(live[0].digest)) throw Error('Missing artifact digest')
  return live[0]
}

// The UI 0.3.0 plan predates changeset provenance. #84 restored pending notes
// and grouped older component PRs. The UI page lists UI and offline Storybook
// work. Icon artwork, renames and icon-package restructuring belong on Icons releases.
export function recordedPRs(source, name, detail) {
  const prs = detail?.prs ?? []
  if (name !== UI || source !== 'eb1350d325a7f5a011d411312c03b356cfce7a50') return prs
  const reviewed = new Set([46, 49, 51, 52, 53, 55, 56, 58, 60, 64, 69, 70, 76, 84])
  return prs.filter((pr) => reviewed.has(pr.number))
}

export function changesetSource(id, base) {
  // On main a normal merge introduces the path in its first-parent diff.
  // Disable rename detection so a newly named note has an introduction too.
  const commit = git(
    'log',
    '--first-parent',
    '--no-renames',
    '--diff-filter=A',
    '-1',
    '--format=%H',
    base,
    '--',
    ':(literal).changeset/' + id + '.md',
  )
  if (!commit) throw Error('找不到 changeset 的来源提交：' + id)
  return { id, commit }
}

export function sourcePRs(sources, base, previous = [], cache = new Map()) {
  const result = new Map(previous.map((pr) => [pr.number, pr]))
  for (const { commit } of sources) {
    if (!cache.has(commit)) {
      const prs = mergedPRsForCommit(commit).filter((pr) => !isManagedBranch(pr.head.ref))
      let matches = prs.filter((pr) => pr.merge_commit_sha === commit)
      // Rebase-and-merge can introduce the note before the PR's last commit.
      if (!matches.length && prs.length) {
        const later = new Set(lines(git('rev-list', '--first-parent', commit + '..' + base)))
        matches = prs.filter((pr) => later.has(pr.merge_commit_sha))
      }
      if (matches.length > 1) throw Error('无法唯一确定 changeset 的来源 PR：' + commit)
      cache.set(commit, matches[0])
    }
    const pr = cache.get(commit)
    if (pr) result.set(pr.number, { number: pr.number, title: pr.title })
  }
  return [...result.values()].sort((a, b) => a.number - b.number)
}

export function changedBuildJobs(base, head, files) {
  const file = '.github/workflows/publish.yml'
  if (!files.includes(file)) return false
  const jobsAt = (ref) =>
    git('ls-tree', ref, '--', file)
      ? git('show', ref + ':' + file)
          .split(/(?=^  [a-z][\w-]*:\s*$)/m)
          .filter((section) => /^  (?:build-and-test|verify-artifacts|build-and-pack|verify-pack):/m.test(section))
          .join('')
      : ''
  return jobsAt(base) !== jobsAt(head)
}
export function isBatchStale(batch, parent) {
  if (!ancestor(batch.base, parent)) throw Error('批次基线不在 main 历史中')
  const drift = lines(git('diff', '--name-only', batch.base, parent))
  return (
    (batch.kind === 'recovery' && changedBuildJobs(batch.base, parent, drift)) ||
    drift.some(
      (f) =>
        f === scopeFile ||
        f === planFile ||
        f === '.changeset/config.json' ||
        (/^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(f) &&
          [batch.base, parent].some(
            (rev) =>
              git('ls-tree', rev, '--', f) &&
              /^---\s*\n[\s\S]*?:\s*['"]?(?:patch|minor|major)\b/m.test(git('show', rev + ':' + f)),
          )) ||
        (batch.kind === 'recovery' && batch.scope.some((p) => affects(f, p.name))),
    )
  )
}
