import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { allocate, ordinary, pendingNotes } from '../../scripts/release/batch-route.mjs'
import { prepareReviewedBatch } from '../../scripts/release/manage-batch-pr.mjs'
import { attach, finishReleasePages } from '../../scripts/release/finish-batch-release.mjs'
import {
  anchor,
  changesetSource,
  sourcePRs,
  directory,
  git,
  ICONS,
  isBatchStale,
  planFile,
  pushedPR,
  read,
  releaseRunSource,
  UI,
} from '../../scripts/release/batch-state.mjs'

function releaseRepository(t) {
  const cwd = process.cwd()
  const root = mkdtempSync(path.join(tmpdir(), 'yakit-recovery-pr-'))
  process.chdir(root)
  t.after(() => {
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  })
  const write = (file, data) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n')
  }
  const commit = (msg) => {
    git('add', '.')
    git('commit', '-qm', msg)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '--initial-branch=main')
  git('config', 'user.name', 'Release fixture')
  git('config', 'user.email', 'release@example.invalid')
  write('.gitignore', 'node_modules\n')
  symlinkSync(path.resolve(import.meta.dirname, '../../node_modules'), 'node_modules', 'dir')
  write('package.json', { name: 'fixture', private: true })
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n')
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write('.changeset/config.json', {
    changelog: '@changesets/cli/changelog',
    access: 'public',
    commit: false,
    baseBranch: 'main',
    fixed: [],
    linked: [],
    ignore: [],
  })
  for (const name of [UI, ICONS]) {
    write(directory(name) + '/package.json', {
      name,
      version: '0.2.9',
      ...(name === UI ? { dependencies: { [ICONS]: 'workspace:*' } } : {}),
    })
    write(directory(name) + '/CHANGELOG.md', '# Changes\n\n## 0.2.9\n\n- Previous changes.\n')
  }
  const oldPath = process.env.PATH
  const oldRepo = process.env.GITHUB_REPOSITORY
  const repository = { full_name: 'example/library' }
  process.env.PATH = path.resolve('.git') + path.delimiter + oldPath
  process.env.GITHUB_REPOSITORY = repository.full_name
  t.after(() => {
    process.env.PATH = oldPath
    if (oldRepo === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = oldRepo
  })
  writeFileSync(
    '.git/gh',
    `#!/usr/bin/env node
const fs = require('node:fs')
const sha = process.argv[3].match(/[/]commits[/]([0-9a-f]{40})[/]pulls[?]/)[1]
fs.appendFileSync('.git/lookups', sha + '\\n')
process.stdout.write(JSON.stringify([JSON.parse(fs.readFileSync('.git/prs.json'))[sha] ?? []]))
`,
    { mode: 0o755 },
  )
  const responses = {}
  const respond = (sha, ...prs) => {
    responses[sha] = prs
    write('.git/prs.json', responses)
  }
  const associate = (sha, number, title, merged = sha) =>
    respond(sha, {
      number,
      title,
      base: { ref: 'main', repo: repository },
      head: { ref: 'feature' },
      merged_at: '2026-01-01',
      merge_commit_sha: merged,
    })
  write('.git/prs.json', responses)
  const base = commit('published pair')
  for (const name of [UI, ICONS]) git('tag', name + '@0.2.9', base)
  const changeset = (id, name, type, summary) =>
    write('.changeset/' + id + '.md', '---\n"' + name + '": ' + type + '\n---\n\n' + summary + '\n')
  return { changeset, commit, base, respond, associate }
}

test('a push uses the exact main merge, while an old squash run resolves its bot PR head', (t) => {
  const { base, commit, respond } = releaseRepository(t)
  writeFileSync('README.md', 'squashed release')
  const merged = commit('Version Packages')
  git('update-ref', 'refs/remotes/origin/main', merged)
  const repository = { full_name: 'example/library' }
  const branch = 'changeset-release/main'
  const pr = {
    number: 85,
    merged_at: '2026-12-07',
    merge_commit_sha: merged,
    base: { ref: 'main', repo: repository },
    head: { ref: branch, repo: repository, sha: 'f'.repeat(40) },
    user: { login: 'github-actions[bot]' },
  }
  const run = {
    path: '.github/workflows/publish.yml',
    repository,
    event: 'pull_request_target',
    head_branch: branch,
    head_sha: pr.head.sha,
  }
  const candidates = [pr, { ...pr, merged_at: null }, { ...pr, base: { ref: 'other', repo: repository } }]
  respond(merged, ...candidates)
  respond(pr.head.sha, ...candidates)
  assert.equal(pushedPR(merged).number, 85)
  assert.equal(pushedPR(base), undefined)
  assert.equal(releaseRunSource(run), merged)
  assert.equal(releaseRunSource({ ...run, event: 'push', head_branch: 'main', head_sha: merged }), merged)
  assert.throws(() => releaseRunSource({ ...run, head_branch: 'other' }), /无法核实/)
  respond(pr.head.sha, { ...pr, user: { login: 'contributor' } })
  assert.throws(() => releaseRunSource(run), /无法核实/)
  respond(merged, pr, { ...pr, number: 86 })
  assert.throws(() => pushedPR(merged), /唯一/)
})

for (const strategy of ['merge', 'squash', 'rebase']) {
  test(strategy + ' uses outstanding notes on latest main even when the event checkout is older', async (t) => {
    const { changeset, commit, base, associate } = releaseRepository(t)
    git('switch', '-qc', 'feature')
    changeset('button', UI, 'patch', 'Fix button')
    commit('add a UI changeset')
    writeFileSync('README.md', 'updated docs')
    commit('update docs last')
    git('switch', '-q', 'main')
    if (strategy === 'rebase') {
      writeFileSync('other.md', 'an intervening PR')
      commit('another merge on main')
      git('rebase', 'main', 'feature')
      git('switch', '-q', 'main')
      git('merge', '--ff-only', 'feature')
    } else if (strategy === 'squash') {
      git('merge', '--squash', 'feature')
      commit('squash feature')
    } else {
      git('merge', '--no-ff', '-qm', 'merge feature', 'feature')
    }
    const merged = git('rev-parse', 'main')
    const source = changesetSource('button', merged)
    assert.equal(source.commit, strategy === 'rebase' ? git('rev-parse', merged + '^') : merged)
    associate(source.commit, 7, 'Add button', merged)
    assert.deepEqual(sourcePRs([source], merged), [{ number: 7, title: 'Add button' }])
    git('update-ref', 'refs/remotes/origin/main', merged)
    git('switch', '--detach', base)
    assert.deepEqual(await ordinary(), [{ kind: 'version', names: [UI], frozen: [] }])
    assert.equal(git('rev-parse', 'HEAD'), merged)

    git('switch', '-q', 'main')
    rmSync('.changeset/button.md')
    const consumed = commit('remove the outstanding changeset')
    git('update-ref', 'refs/remotes/origin/main', consumed)
    git('switch', '--detach', merged)
    assert.deepEqual(await ordinary(), [])
  })
}

test('a repair without a changeset uses the net changes since the failed package build', (t) => {
  const { base, commit } = releaseRepository(t)
  const pending = (name) => ({
    name,
    state: { phase: 'building', run: '99', source: base },
    batch: { scope: [{ name }] },
  })
  const work = (name) => allocate({ notes: [], pending: [pending(name)] })
  const dir = 'scripts/release'
  mkdirSync(dir, { recursive: true })
  writeFileSync(dir + '/send-batch-package.mjs', 'send fix')
  writeFileSync(directory(ICONS) + '/icon.ts', 'icon fix')
  commit('fix the sender and Icons')
  assert.deepEqual(work(UI), [])
  assert.deepEqual(work(ICONS)[0].names, [ICONS])
  const joint = [pending(ICONS), pending(UI)]
  for (const p of joint) p.batch.scope = [{ name: ICONS }, { name: UI }]
  assert.deepEqual(allocate({ notes: [], pending: joint })[0].names, [ICONS, UI])
  for (const script of [
    'verify-tarball-consumer',
    'check-workspace-boundary',
    'check-release-deferral',
    'check-release-state',
    'changeset-release-scope',
    'emit-release-identity',
    'removed-ui-runtime-scan',
  ]) {
    const file = dir + '/' + script + '.mjs'
    writeFileSync(file, 'build fix')
    commit('fix ' + script)
    writeFileSync('README.md', script)
    commit('docs only')
    assert.deepEqual(work(UI)[0]?.frozen, [UI], script)
    rmSync(file)
    commit('revert build fix')
    assert.deepEqual(work(UI), [])
  }
})

test('real Changesets recovery keeps the failed version, bumps the new package and consumes both notes once', async (t) => {
  const { changeset, commit } = releaseRepository(t)
  changeset('icons', ICONS, 'minor', 'Original icons')
  const feature = commit('release note')
  const first = await prepareReviewedBatch({ kind: 'version', names: [ICONS], frozen: [] }, feature, { number: 1 })
  assert.equal(first.scope[0].version, '0.3.0')
  const failed = commit('Version Packages')
  assert.equal(anchor(failed, ICONS, '0.3.0'), failed)
  changeset('repair', ICONS, 'patch', 'Fix icons')
  changeset('button', UI, 'minor', 'New button')
  const fix = commit('reviewed fixes')
  const repaired = await prepareReviewedBatch(
    { kind: 'recovery', run: '99', source: failed, names: [ICONS, UI], frozen: [ICONS] },
    fix,
    { number: 3 },
  )
  assert.deepEqual(repaired.scope, [
    { name: ICONS, version: '0.3.0' },
    { name: UI, version: '0.3.0' },
  ])
  assert.equal(read(planFile).originalRun, '99')
  const log = readFileSync(directory(ICONS) + '/CHANGELOG.md', 'utf8')
  assert.equal(log.match(/^## 0\.3\.0$/gm).length, 1)
  assert.match(log, /Fix icons/)
  assert.match(log, /Original icons/)
  assert.match(readFileSync(directory(UI) + '/CHANGELOG.md', 'utf8'), /New button/)
  assert.equal(existsSync('.changeset/repair.md'), false)
  assert.equal(existsSync('.changeset/button.md'), false)
  assert.deepEqual(await pendingNotes(), [])
})

test('a merged stale plan folds in later notes once, using the original per-package version', async (t) => {
  const { changeset, commit } = releaseRepository(t)
  changeset('button', UI, 'minor', 'Original button')
  const base = commit('button feature')
  git('switch', '-qc', 'release')
  const first = await prepareReviewedBatch({ kind: 'version', names: [UI], frozen: [] }, base)
  commit('Version Packages')

  git('switch', '-q', 'main')
  changeset('dropdown', UI, 'minor', 'New dropdown')
  changeset('icons', ICONS, 'patch', 'New icon')
  const parent = commit('new features while the PR was open')
  git('merge', '--no-ff', '-qm', 'merge stale release PR', 'release')
  const merged = git('rev-parse', 'HEAD')
  assert.equal(isBatchStale(first, parent), true)

  const work = { kind: 'recovery', source: merged, run: '99', names: [ICONS, UI], frozen: [UI] }
  const replacement = await prepareReviewedBatch(work, merged)
  assert.deepEqual(replacement.scope, [
    { name: ICONS, version: '0.2.10' },
    { name: UI, version: '0.3.0' },
  ])
  const reviewed = commit('replacement reviewed and merged')
  assert.equal(isBatchStale(replacement, merged), false)

  changeset('breaking', UI, 'major', 'Breaking API change')
  const latest = commit('breaking change before publication')
  const next = await prepareReviewedBatch({ ...work, source: reviewed, frozen: [ICONS, UI] }, latest)
  assert.deepEqual(next.scope, [
    { name: ICONS, version: '0.2.10' },
    { name: UI, version: '1.0.0' },
  ])
  assert.equal(next.details[UI].previous, '0.2.9')
  const log = readFileSync(directory(UI) + '/CHANGELOG.md', 'utf8')
  for (const entry of ['Original button', 'New dropdown', 'Breaking API change', '## 1.0.0']) {
    assert.equal(log.split(entry).length - 1, 1)
  }
  assert.doesNotMatch(log, /^## 0\.3\.0$/m)
  assert.deepEqual(await pendingNotes(), [])
})

test('Icons source drift leaves UI-only recovery fresh; a joint recovery must refresh', (t) => {
  const { commit, base } = releaseRepository(t)
  writeFileSync(directory(ICONS) + '/icon.ts', 'export const icon = 1')
  const parent = commit('unreleased Icons implementation')
  const batch = { kind: 'recovery', base, scope: [{ name: UI }] }
  assert.equal(isBatchStale(batch, parent), false)
  assert.equal(isBatchStale({ ...batch, scope: [...batch.scope, { name: ICONS }] }, parent), true)
})

test('a shared changeset keeps its origin when one package consumes it before the other', async (t) => {
  const { commit, associate } = releaseRepository(t)
  writeFileSync('.changeset/shared.md', `---\n"${UI}": minor\n"${ICONS}": patch\n---\n\nShared feature\n`)
  const origin = commit('shared note')
  associate(origin, 21, 'Shared feature')
  const prepare = (name, base) => prepareReviewedBatch({ kind: 'version', names: [name], frozen: [] }, base)
  const ui = await prepare(UI, origin)
  const partial = commit('consume UI and keep Icons')
  const icons = await prepare(ICONS, partial)
  for (const detail of [ui.details[UI], icons.details[ICONS]]) {
    assert.deepEqual(detail.changesets, [{ id: 'shared', commit: origin }])
    assert.deepEqual(detail.prs, [{ number: 21, title: 'Shared feature' }])
  }
})

test('finalization retries only the consumed changeset sources, including a later note-only PR', async (t) => {
  const { changeset, commit, associate } = releaseRepository(t)
  const source = directory(UI) + '/button.ts'
  writeFileSync(source, 'export const button = 1')
  commit('button implementation without changeset')
  changeset('icons', ICONS, 'minor', 'Independent icons')
  const icons = commit('icons outside the UI release')
  associate(icons, 43, 'Independent icons')
  changeset('button', UI, 'minor', 'Button update')
  changeset('button-more', UI, 'patch', 'More button changes')
  const base = commit('record release notes')
  const batch = await prepareReviewedBatch({ kind: 'version', names: [UI], frozen: [] }, base)
  assert.deepEqual(batch.details[UI].prs, [])
  assert.deepEqual(readFileSync('.git/lookups', 'utf8').trim().split('\n'), [base])
  assert.equal(existsSync('.changeset/icons.md'), true)
  const released = commit('Version Packages')
  git('tag', UI + '@0.3.0', released)
  writeFileSync(source, 'export const button = 2')
  commit('next UI change after the release')

  let body
  const finish = () =>
    finishReleasePages(
      batch.scope[0],
      released,
      'docs.zip',
      {},
      (page) => {
        body = page.body
      },
      () => {},
    )
  await finish()
  assert.equal(body, '')
  associate(base, 42, 'Fix button')
  await finish()
  assert.equal(body, '- #42 Fix button')
  assert.deepEqual(new Set(readFileSync('.git/lookups', 'utf8').trim().split('\n')), new Set([base]))
})

test('UI recovery recreates the missing original Icons release and attaches the repaired ZIP to both pages', async (t) => {
  const { changeset, commit, associate } = releaseRepository(t)
  changeset('button', UI, 'minor', 'New button')
  const button = commit('UI feature')
  associate(button, 11, 'New button')
  changeset('icons', ICONS, 'patch', 'Original icons')
  const base = commit('changesets')
  associate(base, 12, 'Original icons')
  await prepareReviewedBatch({ kind: 'version', names: [ICONS, UI], frozen: [] }, base)
  const original = commit('Version Packages')
  const iconsTag = ICONS + '@0.2.10'
  git('tag', iconsTag, original)

  const repair = async (source, text, number) => {
    changeset('repair', UI, 'patch', text)
    const head = commit(text)
    associate(head, number, text)
    await prepareReviewedBatch({ kind: 'recovery', run: '99', source, names: [UI], frozen: [UI] }, head)
    return commit('reviewed UI recovery')
  }
  const first = await repair(original, 'Repair button', 13)
  const fixed = await repair(first, 'Final UI fix', 14)
  const uiTag = UI + '@0.3.0'
  git('tag', uiTag, fixed)

  const pages = new Map()
  const uploads = []
  const ensurePage = (metadata) => {
    if (!pages.has(metadata.tag)) pages.set(metadata.tag, { ...metadata, assets: [] })
  }
  const service = {
    get: (tag) => pages.get(tag).assets,
    upload: (tag, file, source) => {
      uploads.push({ tag, file, source })
      pages.get(tag).assets.push({ name: zip.filename, digest: 'sha256:' + zip.sha256, label: 'yakit-docs:' + source })
    },
  }
  const zip = { filename: 'storybook-ui-0.3.0-icons-0.2.10.zip', sha256: 'repaired-digest' }
  const finish = () =>
    finishReleasePages(
      { name: UI, version: '0.3.0' },
      fixed,
      'repaired.zip',
      zip,
      ensurePage,
      (tag, file, zip, source) => attach(tag, file, zip, source, service),
    )
  await finish()
  await finish()
  assert.deepEqual(
    uploads,
    [uiTag, iconsTag].map((tag) => ({ tag, file: 'repaired.zip', source: fixed })),
  )
  assert.equal(pages.get(iconsTag).sha, original)
  assert.equal(pages.get(iconsTag).body, '- #12 Original icons')
  assert.equal(pages.get(uiTag).sha, fixed)
  assert.equal(pages.get(uiTag).body, '- #11 New button\n- #13 Repair button\n- #14 Final UI fix')

  git('tag', '-f', iconsTag, fixed)
  await assert.rejects(finish(), /tag 指向不同提交/)
})
