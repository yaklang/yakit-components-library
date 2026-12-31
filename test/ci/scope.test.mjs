import assert from 'node:assert/strict'
import test from 'node:test'
import { classify, changedPaths, isVersionOnlyPackageManifest } from '../../scripts/ci/scope.mjs'

test('docs skip expensive jobs; icon assets run full icons and consumer checks', () => {
  assert.ok(Object.values(classify(['docs/icon-maintenance.md'])).every((value) => !value))
  const flags = classify(['packages/yakit-ui-icons/src/outline/1-2.svg'])
  assert.equal(flags.icons, true)
  assert.equal(flags.integration, true)
  assert.equal(flags.ui, false)
  assert.equal(flags.storybook, false)
  assert.equal(flags.platforms, false)
  assert.deepEqual(classify(['packages/yakit-ui-icons/catalog/index.html']), flags)
})
test('shared icon code runs UI and platform checks; UI does not repeat icon tests', () => {
  const icons = classify(['packages/yakit-ui-icons/config/svgReactTransform.ts'])
  for (const key of ['icons', 'ui', 'isolation', 'platforms']) assert.equal(icons[key], true)
  const ui = classify(['packages/yakit-ui/src/components/Button/index.tsx'])
  assert.equal(ui.ui, true)
  assert.equal(ui.icon_build, true)
  assert.equal(ui.icons, false)
})
test('independent workflows, CI scripts, release tools and auto-import tests select only relevant jobs', () => {
  for (const file of [
    '.github/workflows/release-notify.yml',
    'scripts/ci/release-notify.mjs',
    'scripts/ci/scope.mjs',
    'test/ci/release-notify.test.mjs',
  ]) {
    assert.ok(
      Object.values(classify([file])).every((value) => !value),
      file,
    )
  }

  for (const file of [
    '.github/workflows/publish.yml',
    'scripts/release/check-release-state.mjs',
    'scripts/release/sync-npmmirror.mjs',
    'test/release/sync-npmmirror.test.mjs',
  ]) {
    const flags = classify([file])
    assert.equal(flags.release_tools, true, file)
    for (const key of ['icons', 'icon_build', 'ui', 'integration', 'storybook', 'isolation', 'platforms']) {
      assert.equal(flags[key], false, `${file} should not trigger ${key}`)
    }
  }

  const autoImportFlags = classify(['test/auto-import/icon-auto-import.test.mjs'])
  assert.equal(autoImportFlags.integration, true)
  assert.equal(autoImportFlags.icon_build, true)
  for (const key of ['icons', 'ui', 'storybook', 'release_tools', 'isolation', 'platforms']) {
    assert.equal(autoImportFlags[key], false, `test/auto-import should not trigger ${key}`)
  }

  for (const file of ['.changeset/icon-fix.md', '.changeset/release-batch.json', '.changeset/release-plan.json']) {
    const flags = classify([file])
    assert.equal(flags.release_tools, true, file)
    for (const key of ['icons', 'icon_build', 'ui', 'integration', 'storybook', 'isolation', 'platforms']) {
      assert.equal(flags[key], false, `${file} should not trigger ${key}`)
    }
  }
  const changesetConfigFlags = classify(['.changeset/config.json'])
  for (const key of ['release_tools', 'integration', 'storybook', 'icon_build']) {
    assert.equal(changesetConfigFlags[key], true, `.changeset/config.json should trigger ${key}`)
  }
  for (const file of ['pnpm-lock.yaml', '.github/workflows/ci.yml', 'new-tool.config.js'])
    assert.ok(Object.values(classify([file])).every(Boolean))
})
test('package and type contract inputs select release tests without losing package checks', () => {
  for (const name of ['yakit-ui', 'yakit-ui-icons']) {
    for (const file of [
      'package.json',
      'tsconfig.lib.json',
      'test/types/tsconfig.json',
      'test/types/tsconfig.public.json',
      'test/types/spin-public.test.tsx',
    ]) {
      const path = `packages/${name}/${file}`
      for (const input of [path, path.replaceAll('/', '\\')]) {
        const flags = classify([input])
        assert.equal(flags.release_tools, true, input)
        assert.equal(flags[name === 'yakit-ui' ? 'ui' : 'icons'], true, input)
        assert.equal(flags.integration, true, input)
        assert.equal(flags.icon_build, true, input)
      }
    }
  }
  for (const file of [
    'packages/yakit-ui/src/components/Spin/Spin.tsx',
    'packages/yakit-ui/test/components/spin-behavior.test.tsx',
    'packages/yakit-ui-icons/src/outline/1-2.svg',
  ])
    assert.equal(classify([file]).release_tools, false, file)
})
test('rename paths are treated as deletion plus addition; unavailable base runs all', () => {
  const git = (_command, args) => {
    assert.ok(args.includes('--no-renames'))
    assert.ok(args.includes('-z'))
    return 'packages/yakit-ui-icons/src/outline/old.svg\0docs/new.md\0'
  }
  assert.equal(classify(changedPaths('before', 'after', { git })).icons, true)
  assert.equal(changedPaths('000000'), null)
  assert.equal(
    changedPaths('missing', 'HEAD', {
      git: () => {
        throw new Error()
      },
    }),
    null,
  )
})
test('PR compares from merge base', () => {
  const calls = []
  changedPaths('target', 'merge', {
    pullRequest: true,
    git: (_cmd, args) => {
      calls.push(args)
      return calls.length === 1 ? 'base\n' : ''
    },
  })
  assert.deepEqual(calls[0], ['merge-base', 'target', 'merge'])
  assert.deepEqual(calls[1].slice(-2), ['base', 'merge'])
})

test('split original files select icon checks; transformation and display policy also select platforms', () => {
  for (const file of ['config/icon-sources/svg/key/1-2.svg', 'config/icon-sources/evidence/key/1-2.json']) {
    const flags = classify([`packages/yakit-ui-icons/${file}`])
    assert.equal(flags.icons, true)
    assert.equal(flags.platforms, false)
  }
  for (const file of ['config/icon-project/outline.json', 'config/icon-display.json']) {
    const flags = classify([`packages/yakit-ui-icons/${file}`])
    assert.equal(flags.icons, true)
    assert.equal(flags.platforms, true)
    assert.equal(flags.storybook, true)
  }
})

test('standalone stories select the documentation build without package release gates', () => {
  const flags = classify(['storybook/stories/ui/Input.stories.tsx'])
  assert.equal(flags.storybook, true)
  assert.equal(flags.icon_build, true)
  assert.equal(flags.release_tools, false)
  assert.equal(flags.integration, true)
})

test('icon unit tests and pure icon runtime source avoid platform jobs', () => {
  for (const file of [
    'packages/yakit-ui-icons/test/icons/icon-paint-semantics.test.ts',
    'test/icons/icon-check.test.mjs',
  ]) {
    const flags = classify([file])
    assert.equal(flags.icons, true, file)
    assert.equal(flags.icon_build, true, file)
    for (const key of ['platforms', 'ui', 'storybook', 'integration', 'isolation', 'release_tools']) {
      assert.equal(flags[key], false, `${file} should not trigger ${key}`)
    }
  }

  const runtimeFlags = classify(['packages/yakit-ui-icons/src/components/Icon.tsx'])
  for (const key of ['icons', 'icon_build', 'integration', 'ui', 'storybook']) {
    assert.equal(runtimeFlags[key], true, `runtime icon source should trigger ${key}`)
  }
  assert.equal(runtimeFlags.platforms, false)

  for (const file of [
    'scripts/icons/check.mjs',
    'packages/yakit-ui-icons/scripts/update-icons.mjs',
    'packages/yakit-ui-icons/vite.config.ts',
  ]) {
    assert.equal(classify([file]).platforms, true, `${file} should trigger platforms`)
  }
})

test('version-only package.json updates run release_tools without platform or UI jobs', () => {
  const makeGit = (before, after) => (_cmd, args) => {
    assert.equal(args[0], 'show')
    return JSON.stringify(args[1].startsWith('base:') ? before : after)
  }

  assert.equal(
    isVersionOnlyPackageManifest('packages/yakit-ui-icons/package.json', 'base', 'head', {
      git: makeGit(
        { name: '@yakit-libs/yakit-ui-icons', version: '0.3.8', scripts: { build: 'vite build' } },
        { scripts: { build: 'vite build' }, name: '@yakit-libs/yakit-ui-icons', version: '0.3.9' },
      ),
    }),
    true,
  )
  assert.equal(
    isVersionOnlyPackageManifest('packages/yakit-ui-icons/package.json', 'base', 'head', {
      git: makeGit(
        { name: '@yakit-libs/yakit-ui-icons', version: '0.3.8', dependencies: { a: '1.0.0' } },
        { name: '@yakit-libs/yakit-ui-icons', version: '0.3.9', dependencies: { a: '1.0.1' } },
      ),
    }),
    false,
  )
  assert.equal(
    isVersionOnlyPackageManifest('packages/yakit-ui-icons/package.json', 'base', 'head', {
      git: makeGit(
        { name: '@yakit-libs/yakit-ui-icons', version: '0.3.8', exports: { '.': './a.js' } },
        { name: '@yakit-libs/yakit-ui-icons', version: '0.3.8', exports: { '.': './b.js' } },
      ),
    }),
    false,
  )
  assert.equal(
    isVersionOnlyPackageManifest('packages/yakit-ui-icons/package.json', 'base', 'head', {
      git: () => {
        throw new Error('git failed')
      },
    }),
    false,
  )
  assert.equal(
    isVersionOnlyPackageManifest('package.json', 'base', 'head', {
      git: makeGit({ version: '1.0.0' }, { version: '1.0.1' }),
    }),
    false,
  )

  const versionPrFlags = classify(
    [
      '.changeset/release-batch.json',
      '.changeset/release-plan.json',
      '.changeset/fix.md',
      'packages/yakit-ui-icons/CHANGELOG.md',
      'packages/yakit-ui-icons/package.json',
    ],
    { versionOnlyFiles: ['packages/yakit-ui-icons/package.json'] },
  )
  assert.equal(versionPrFlags.release_tools, true)
  for (const key of ['icons', 'icon_build', 'ui', 'integration', 'storybook', 'isolation', 'platforms']) {
    assert.equal(versionPrFlags[key], false, `Version Packages PR should not trigger ${key}`)
  }
})

test('root non-build configs, AGENTS.md, LICENSE and UI unit tests run only relevant checks', () => {
  for (const file of ['.prettierrc', '.gitignore', '.gitattributes', 'AGENTS.md']) {
    assert.ok(
      Object.values(classify([file])).every((value) => !value),
      file,
    )
  }

  const licenseFlags = classify(['LICENSE'])
  assert.equal(licenseFlags.release_tools, true)
  for (const key of ['icons', 'icon_build', 'ui', 'integration', 'storybook', 'isolation', 'platforms']) {
    assert.equal(licenseFlags[key], false, `LICENSE should not trigger ${key}`)
  }

  const syncSkillFlags = classify(['.agents/skills/sync-icon-sources/SKILL.md'])
  assert.equal(syncSkillFlags.icons, true)
  assert.equal(syncSkillFlags.icon_build, true)

  const uiTestFlags = classify(['packages/yakit-ui/test/components/spin-behavior.test.tsx'])
  assert.equal(uiTestFlags.ui, true)
  assert.equal(uiTestFlags.integration, true)
  assert.equal(uiTestFlags.icon_build, true)
  for (const key of ['storybook', 'platforms', 'release_tools', 'icons', 'isolation']) {
    assert.equal(uiTestFlags[key], false, `UI unit test should not trigger ${key}`)
  }

  assert.equal(classify(['packages/yakit-ui/src/components/Button/index.tsx']).storybook, true)
})
