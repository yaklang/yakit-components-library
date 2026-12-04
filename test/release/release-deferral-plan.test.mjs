import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { versionPackages } from '../../scripts/release/changeset-release-scope.mjs'
import { checkReleaseDeferral } from '../../scripts/release/check-release-deferral.mjs'

const UI = '@yakit-libs/yakit-ui'
const ICONS = '@yakit-libs/yakit-ui-icons'
const TARGET_VERSION = '0.3.1'
const ui = {
  name: UI,
  version: '0.2.3',
  dependencies: { [ICONS]: 'workspace:*' },
}
const icons = { name: ICONS, version: '0.3.0' }

function commitFixture(directory) {
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' })
  git('add', '.')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'fixture',
  )
}

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'yakit-deferral-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const files = {
    'package.json': { name: 'release-fixture', private: true },
    'packages/yakit-ui/package.json': ui,
    'packages/yakit-ui-icons/package.json': icons,
    '.changeset/config.json': {
      changelog: false,
      commit: false,
      access: 'public',
      baseBranch: 'main',
      ignore: [],
      privatePackages: { version: false, tag: false },
    },
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'turbo.json': { tasks: {} },
    'storybook/.storybook/preview.tsx': 'export default {};\n',
    'packages/yakit-ui/test/icon.test.ts': '// reviewed test\n',
    'packages/yakit-ui/tsconfig.json': { compilerOptions: {} },
    'packages/yakit-ui-icons/tsconfig.json': { compilerOptions: {} },
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
    '.changeset/new-icons.md': `---\n"${ICONS}": patch\n---\n\nNew icons.\n`,
  }
  for (const [file, value] of Object.entries(files)) {
    const target = path.join(directory, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' })
  git('init', '-q', '--initial-branch=main')
  commitFixture(directory)
  return directory
}

test('actual Changesets preserves workspace UI through versioning and the subsequent publish plan', async (t) => {
  const directory = await fixture(t)
  // Model Actions' detached PR checkout: origin/main exists, local main does not.
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' })
  git('checkout', '--detach', '-q')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('branch', '-D', 'main')
  const workflow = await readFile(path.resolve(import.meta.dirname, '../../.github/workflows/ci.yml'), 'utf8')
  const prepareBase = workflow
    .split('\n')
    .find((line) => line.trim().startsWith('git show-ref --verify --quiet refs/heads/main'))
  assert.ok(prepareBase, 'CI must make the Changesets base reference available')
  execFileSync('sh', ['-eu', '-c', prepareBase.trim()], {
    cwd: directory,
    stdio: 'pipe',
  })
  assert.equal((await checkReleaseDeferral({ directory })).phase, 'version')
  const uiPath = path.join(directory, 'packages/yakit-ui/package.json')
  const before = await readFile(uiPath, 'utf8')
  await versionPackages(directory)
  assert.equal(await readFile(uiPath, 'utf8'), before)
  commitFixture(directory)
  assert.equal((await checkReleaseDeferral({ directory })).phase, 'no-deferral')
  const publishPlan = {
    version: 1,
    plan: [[{ kind: 'publish', name: ICONS, version: TARGET_VERSION }]],
  }
  assert.equal((await checkReleaseDeferral({ directory, publishPlan })).phase, 'publish')
  publishPlan.plan[0].push({ kind: 'publish', name: UI, version: '0.2.3' })
  await assert.rejects(checkReleaseDeferral({ directory, publishPlan }), /Publish plan differs/)
})

test('a leftover deferral file cannot freeze the UI version or require it to be ignored', async (t) => {
  const directory = await fixture(t)
  await mkdir(path.join(directory, 'scripts/release'), { recursive: true })
  await writeFile(path.join(directory, 'scripts/release/release-deferral-policy.json'), 'obsolete file')
  await rm(path.join(directory, '.changeset/new-icons.md'))
  await writeFile(path.join(directory, '.changeset/ui.md'), `---\n"${UI}": minor\n---\n\nUI update.\n`)
  assert.deepEqual(await checkReleaseDeferral({ directory }), {
    phase: 'version',
    releases: [{ name: UI, version: '0.3.0' }],
  })
})

test('icons minor alone, a later UI release, and joint changesets preserve the workspace link', async (t) => {
  const directory = await fixture(t)
  const file = (relative) => path.join(directory, relative)
  const add = (id, name, type) =>
    writeFile(file(`.changeset/${id}.md`), `---\n"${name}": ${type}\n---\n\nTest release.\n`)
  const manifest = async (name) => JSON.parse(await readFile(file(`packages/${name}/package.json`), 'utf8'))
  const uiBefore = await readFile(file('packages/yakit-ui/package.json'), 'utf8')
  for (const [iconsBump, uiBump, expected] of [
    ['minor', null, [{ name: ICONS, version: '0.4.0' }]],
    [null, 'patch', [{ name: UI, version: '0.2.4' }]],
    [
      'major',
      'minor',
      [
        { name: UI, version: '0.3.0' },
        { name: ICONS, version: '1.0.0' },
      ],
    ],
  ]) {
    if (iconsBump) await add('new-icons', ICONS, iconsBump)
    if (uiBump) await add('new-ui', UI, uiBump)
    assert.deepEqual((await checkReleaseDeferral({ directory })).releases, expected)
    await versionPackages(directory)
    const plan = { version: 1, plan: [expected.map((r) => ({ kind: 'publish', ...r }))] }
    await checkReleaseDeferral({ directory, publishPlan: plan })
    await assert.rejects(
      checkReleaseDeferral({ directory, publishPlan: { version: 1, plan: [[]] } }),
      /Publish plan differs/,
    )
    assert.equal((await manifest('yakit-ui')).dependencies[ICONS], 'workspace:*')
    if (!uiBump) assert.equal(await readFile(file('packages/yakit-ui/package.json'), 'utf8'), uiBefore)
    if (uiBump) {
      const cwd = file('packages/yakit-ui')
      execFileSync('pnpm', ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'], {
        cwd: directory,
        stdio: 'pipe',
      })
      execFileSync('pnpm', ['pack', '--pack-destination', directory], { cwd, stdio: 'pipe' })
      const tarball = file(`yakit-libs-yakit-ui-${(await manifest('yakit-ui')).version}.tgz`)
      const packed = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }))
      assert.equal(packed.dependencies[ICONS], (await manifest('yakit-ui-icons')).version)
    }
    commitFixture(directory)
  }
})

for (const [file, content] of [
  ['storybook/.storybook/preview.tsx', "export default { theme: 'dark' };\n"],
  ['packages/yakit-ui/test/icon.test.ts', '// changed test\n'],
  ['packages/yakit-ui/src/new.ts', 'export const changed = true;\n'],
  ['pnpm-lock.yaml', "lockfileVersion: '9.0'\n# changed\n"],
  [
    'package.json',
    JSON.stringify({
      name: 'release-fixture',
      private: true,
      engines: { node: '>=24' },
    }),
  ],
  ['packages/yakit-ui-icons/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } })],
]) {
  test(`release scope stays valid after committed changes in ${file}`, async (t) => {
    const directory = await fixture(t)
    const target = path.join(directory, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
    commitFixture(directory)
    assert.equal((await checkReleaseDeferral({ directory })).phase, 'version')
  })
}

test('release scope ignores build outputs and deletion of a test', async (t) => {
  const directory = await fixture(t)
  for (const file of ['packages/yakit-ui/dist/index.js', 'storybook/storybook-static/index.html']) {
    const target = path.join(directory, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, 'generated output')
  }
  assert.equal((await checkReleaseDeferral({ directory })).phase, 'version')
  await rm(path.join(directory, 'packages/yakit-ui/test/icon.test.ts'))
  execFileSync('git', ['add', '-u'], { cwd: directory, stdio: 'pipe' })
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'delete test',
    ],
    { cwd: directory, stdio: 'pipe' },
  )
  assert.equal((await checkReleaseDeferral({ directory })).phase, 'version')
})
