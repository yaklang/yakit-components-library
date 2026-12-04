import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pendingNotes } from '../../scripts/release/batch-route.mjs'
import { prepareReviewedBatch } from '../../scripts/release/manage-batch-pr.mjs'
import { attach, finishReleasePages } from '../../scripts/release/finish-batch-release.mjs'
import { anchor, directory, git, ICONS, isBatchStale, planFile, read, UI } from '../../scripts/release/batch-state.mjs'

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
  const base = commit('published pair')
  for (const name of [UI, ICONS]) git('tag', name + '@0.2.9', base)
  const changeset = (id, name, type, summary) =>
    write('.changeset/' + id + '.md', '---\n"' + name + '": ' + type + '\n---\n\n' + summary + '\n')
  return { changeset, commit, base }
}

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

test('UI recovery recreates the missing original Icons release and attaches the repaired ZIP to both pages', async (t) => {
  const { changeset, commit } = releaseRepository(t)
  changeset('button', UI, 'minor', 'New button')
  changeset('icons', ICONS, 'patch', 'Original icons')
  const base = commit('changesets')
  await prepareReviewedBatch({ kind: 'version', names: [ICONS, UI], frozen: [] }, base)
  const original = commit('Version Packages')
  const iconsTag = ICONS + '@0.2.10'
  git('tag', iconsTag, original)

  const repair = async (source, text) => {
    changeset('repair', UI, 'patch', text)
    const head = commit(text)
    await prepareReviewedBatch({ kind: 'recovery', run: '99', source, names: [UI], frozen: [UI] }, head)
    return commit('reviewed UI recovery')
  }
  const first = await repair(original, 'Repair button')
  const fixed = await repair(first, 'Final UI fix')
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
  assert.match(pages.get(iconsTag).body, /Original icons/)
  assert.doesNotMatch(pages.get(iconsTag).body, /button|Final UI fix/)
  assert.equal(pages.get(uiTag).sha, fixed)
  assert.match(pages.get(uiTag).body, /Final UI fix/)

  git('tag', '-f', iconsTag, fixed)
  await assert.rejects(finish(), /tag 指向不同提交/)
})
