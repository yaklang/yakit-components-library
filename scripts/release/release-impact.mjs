#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { assertRecordedReleaseScope, scopeFile } from './changeset-release-scope.mjs'
import { stableVersion } from './stable-version.mjs'
import { ICONS, UI } from './storybook-release.mjs'
import { freezeIconsBaseline, installIconsBaseline, resolveCompatibilityBaseline } from './compatibility-baseline.mjs'
import { buildDeferredImpact, validateDeferredImpact } from './release-deferrals.mjs'

import { assertImpactOutputPublishSafe, PUBLIC_PACKAGES } from './impact-probes.mjs'
export { assertImpactOutputPublishSafe, PUBLIC_PACKAGES } from './impact-probes.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WORKTREE = 'WORKTREE'
const IMPACT_BASELINE_POLICY = JSON.parse(
  await readFile(path.join(ROOT, 'scripts/release/release-impact-baselines.json'), 'utf8'),
)
const IGNORED_PARTS = new Set(['dist', 'node_modules', '.turbo'])
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    )
  return value
}
const stableJson = (value) => JSON.stringify(canonicalize(value))

const SNAPSHOTS = {
  ui: ['packages/yakit-ui'],
  icons: ['packages/yakit-ui-icons'],
  sharedIcons: ['packages/yakit-ui/src/icons'],
  lock: ['pnpm-lock.yaml'],
  toolchain: ['package.json', 'pnpm-workspace.yaml', 'turbo.json'],
  config: ['.changeset/config.json', 'packages/yakit-ui/tsconfig.json', 'packages/yakit-ui-icons/tsconfig.json'],
}

function runGit(args, root = ROOT) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function latestStableTag(root, packageName) {
  const prefix = `${packageName}@`
  return runGit(['tag', '--list', '--sort=-version:refname', `${prefix}*`], root)
    .trim()
    .split('\n')
    .find((tag) => stableVersion.test(tag.slice(prefix.length)))
}

export function releaseSetFromPublishPlan(plan) {
  if (plan?.version !== 1 || !Array.isArray(plan.plan)) throw new Error('unsupported Changesets publish plan')
  const entries = plan.plan.flat()
  const releaseSet = PUBLIC_PACKAGES.filter((packageName) =>
    entries.some((entry) => entry?.kind === 'publish' && entry?.name === packageName),
  )
  if (
    releaseSet.length === 0 ||
    entries.some((entry) => entry?.kind === 'publish' && !PUBLIC_PACKAGES.includes(entry?.name))
  )
    throw new Error('publish plan has an unsupported or empty release set')
  return releaseSet
}

export function releaseVersionsFromPublishPlan(plan) {
  if (plan?.version !== 1 || !Array.isArray(plan.plan)) throw new Error('unsupported Changesets publish plan')
  return Object.fromEntries(
    plan.plan
      .flat()
      .filter((entry) => entry?.kind === 'publish' && PUBLIC_PACKAGES.includes(entry.name))
      .map((entry) => [entry.name, entry.version]),
  )
}

export async function resolveReleaseImpactBaselines({ root = ROOT, policy = IMPACT_BASELINE_POLICY } = {}) {
  if (policy?.schemaId !== 'yakit-ui-release-impact-baselines/v1')
    throw new Error('unsupported release impact baseline policy')
  const baseRevisions = {}
  for (const packageName of PUBLIC_PACKAGES) {
    const tag = latestStableTag(root, packageName)
    if (tag) {
      baseRevisions[packageName] = tag
      continue
    }
    const fallback = policy.initialTagFallbacks?.[packageName]
    if (!fallback) throw new Error(`no reviewed impact baseline tag for ${packageName}`)
    if (
      !fallback.revision ||
      !/^[0-9a-f]{40}$/i.test(fallback.expectedCommit ?? '') ||
      !/^[0-9a-f]{64}$/i.test(fallback.expectedSnapshotHash ?? '') ||
      !stableVersion.test(fallback.expectedVersion)
    )
      throw new Error(`initial baseline identity for ${packageName} is incomplete`)
    const commit = runGit(['rev-parse', '--verify', `${fallback.revision}^{commit}`], root).trim()
    if (commit !== fallback.expectedCommit) throw new Error(`initial baseline commit mismatch for ${packageName}`)
    const manifest = JSON.parse(runGit(['show', `${commit}:packages/yakit-ui-icons/package.json`], root))
    if (manifest.version !== fallback.expectedVersion)
      throw new Error(`initial baseline version mismatch for ${packageName}`)
    const sourceHash = await snapshotHash({
      root,
      revision: commit,
      paths: ['packages/yakit-ui-icons', 'packages/yakit-ui/src/icons'],
    })
    if (sourceHash !== fallback.expectedSnapshotHash)
      throw new Error(`initial baseline snapshot mismatch for ${packageName}`)
    baseRevisions[packageName] = commit
  }
  return baseRevisions
}

async function worktreeFiles(root, relativePath) {
  const absolute = path.join(root, relativePath)
  let metadata
  try {
    metadata = await stat(absolute)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  if (metadata.isFile()) return [relativePath]
  const entries = await readdir(absolute, { withFileTypes: true })
  const files = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED_PARTS.has(entry.name)) continue
    files.push(...(await worktreeFiles(root, path.join(relativePath, entry.name))))
  }
  return files
}

export async function snapshotHash({ root = ROOT, revision, paths }) {
  const files =
    revision === WORKTREE
      ? (await Promise.all(paths.map((item) => worktreeFiles(root, item)))).flat().sort()
      : runGit(['ls-tree', '-r', '--name-only', revision, '--', ...paths], root)
          .trim()
          .split('\n')
          .filter(Boolean)
          .sort()
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file)
    hash.update('\0')
    hash.update(
      revision === WORKTREE ? await readFile(path.join(root, file)) : runGit(['show', `${revision}:${file}`], root),
    )
    hash.update('\0')
  }
  return hash.digest('hex')
}

// Historical releases built icons from UI. New revisions own their source in icons.
// Select paths for each revision separately so frozen baseline hashes remain valid.
export async function iconSourcePaths({ root = ROOT, revision }) {
  let independent
  if (revision === WORKTREE) {
    independent = (await worktreeFiles(root, 'packages/yakit-ui-icons/src/index.tsx')).length > 0
  } else {
    independent =
      runGit(['ls-tree', '--name-only', revision, '--', 'packages/yakit-ui-icons/src/index.tsx'], root).trim().length >
      0
  }
  return independent ? ['packages/yakit-ui-icons'] : ['packages/yakit-ui-icons', 'packages/yakit-ui/src/icons']
}

// Share the exact source/lock/toolchain/config inputs with the early CI gate.
export async function releaseInputHashes({ root = ROOT, revision, packageName }) {
  if (!PUBLIC_PACKAGES.includes(packageName)) throw new Error(`unsupported release input package: ${packageName}`)
  const inputs = {
    sourceHash: packageName === '@yakit-libs/yakit-ui' ? SNAPSHOTS.ui : await iconSourcePaths({ root, revision }),
    lockHash: SNAPSHOTS.lock,
    toolchainHash: SNAPSHOTS.toolchain,
    configHash: SNAPSHOTS.config,
  }
  return Object.fromEntries(
    await Promise.all(
      Object.entries(inputs).map(async ([field, paths]) => [field, await snapshotHash({ root, revision, paths })]),
    ),
  )
}

async function readChangesetDocuments({ root, revision }) {
  if (revision === WORKTREE) {
    const files = await worktreeFiles(root, '.changeset')
    return Promise.all(
      files
        .filter((file) => file.endsWith('.md') && !file.endsWith('README.md'))
        .map(async (file) => [file, await readFile(path.join(root, file), 'utf8')]),
    )
  }
  const files = runGit(['ls-tree', '-r', '--name-only', revision, '--', '.changeset'], root)
    .trim()
    .split('\n')
    .filter((file) => file.endsWith('.md') && !file.endsWith('README.md'))
  return files.map((file) => [file, runGit(['show', `${revision}:${file}`], root)])
}

async function changedChangesetDocuments({ root, baseRevision, headRevision }) {
  const [baseDocuments, headDocuments] = await Promise.all([
    readChangesetDocuments({ root, revision: baseRevision }),
    readChangesetDocuments({ root, revision: headRevision }),
  ])
  const base = new Map(baseDocuments)
  return headDocuments.filter(([file, text]) => !base.has(file) || base.get(file) !== text)
}

export function declaredPackagesFromChangesets(documents) {
  const declared = new Set()
  for (const [file, text] of documents) {
    const frontmatter = text.match(/^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)/)?.[1]
    if (!frontmatter) throw new Error(`Changeset ${file} has no frontmatter`)
    for (const match of frontmatter.matchAll(/^"([^"]+)"\s*:\s*\w+\s*$/gm)) {
      if (PUBLIC_PACKAGES.includes(match[1])) declared.add(match[1])
    }
  }
  return PUBLIC_PACKAGES.filter((name) => declared.has(name))
}

function exactSet(left, right) {
  return stableJson(left) === stableJson(right)
}

function normalizeGeneratedChangelog(content, expectedVersion) {
  if (!expectedVersion) return content
  const text = content.toString('utf8')
  const escaped = expectedVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const versionSection = new RegExp(`(^|\\n)##\\s+${escaped}(?:\\s+[^\\n]*)?\\n[\\s\\S]*?(?=\\n##\\s+|$)`)
  return Buffer.from(
    `${text
      .replace(versionSection, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`,
  )
}

async function publicPackageSnapshot(packageDirectory, options = {}) {
  async function packageFiles(relativePath) {
    const absolute = path.join(packageDirectory, relativePath)
    const metadata = await stat(absolute)
    if (metadata.isFile()) return [relativePath]
    const entries = await readdir(absolute, { withFileTypes: true })
    const files = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)))
      files.push(...(await packageFiles(path.join(relativePath, entry.name))))
    return files
  }
  const files = (await packageFiles('.')).sort()
  if (!files.includes('package.json')) throw new Error(`snapshot ${packageDirectory} has no package.json`)
  const groups = { runtime: [], types: [], css: [], contract: [], content: [] }
  for (const file of files) {
    let content = await readFile(path.join(packageDirectory, file))
    if (file === 'package.json') {
      const manifest = JSON.parse(content.toString('utf8'))
      if (options.expectedVersion) {
        if (options.side === 'head' && manifest.version !== options.expectedVersion)
          throw new Error(`head package version ${manifest.version} does not match planned ${options.expectedVersion}`)
        manifest.version = '<version-packages-noise>'
      }
      content = Buffer.from(`${stableJson(manifest)}\n`)
    }
    if (file === 'CHANGELOG.md') content = normalizeGeneratedChangelog(content, options.expectedVersion)
    const record = `${file}\0${sha256(content)}`
    groups.content.push(record)
    if (/\.d\.(?:ts|mts|cts)$/.test(file)) groups.types.push(record)
    else if (/\.css$/.test(file)) groups.css.push(record)
    else if (/\.(?:js|mjs|cjs)$/.test(file)) groups.runtime.push(record)
    if (file === 'package.json' || /README(?:\.md)?$/i.test(file)) groups.contract.push(record)
  }
  return Object.fromEntries(
    Object.entries(groups).map(([name, records]) => [`${name}Hash`, sha256(records.join('\n'))]),
  )
}

export async function comparePackageSnapshots({
  baseDirectory,
  baseDirectories,
  headDirectory,
  expectedVersions = {},
}) {
  const snapshots = {}
  for (const [name, directory] of Object.entries({
    '@yakit-libs/yakit-ui': 'yakit-ui',
    '@yakit-libs/yakit-ui-icons': 'yakit-ui-icons',
  })) {
    snapshots[name] = {
      base: await publicPackageSnapshot(path.join(baseDirectories?.[name] ?? baseDirectory, directory), {
        expectedVersion: expectedVersions[name],
        side: 'base',
      }),
      head: await publicPackageSnapshot(path.join(headDirectory, directory), {
        expectedVersion: expectedVersions[name],
        side: 'head',
      }),
    }
  }
  return snapshots
}

async function createIsolatedSnapshot({ root, revision, iconsBaseline }) {
  if (revision === WORKTREE)
    throw new Error('WORKTREE cannot be built hermetically; provide --head-snapshot-dir or a committed head revision')
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'yakit-release-impact-'))
  const checkout = path.join(temporaryRoot, 'checkout')
  const snapshotDirectory = path.join(temporaryRoot, 'snapshot')
  runGit(['worktree', 'add', '--detach', checkout, revision], root)
  try {
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], {
      cwd: checkout,
      stdio: 'inherit',
    })
    if (iconsBaseline) await installIconsBaseline(checkout, iconsBaseline)
    else execFileSync('pnpm', ['--filter', ICONS, 'run', 'build'], { cwd: checkout, stdio: 'inherit' })
    execFileSync('pnpm', ['--filter', UI, 'run', iconsBaseline ? 'build:package:prepared' : 'build:package'], {
      cwd: checkout,
      stdio: 'inherit',
    })
    await mkdir(snapshotDirectory, { recursive: true })
    for (const [name, directory] of [
      ['@yakit-libs/yakit-ui', 'yakit-ui'],
      ['@yakit-libs/yakit-ui-icons', 'yakit-ui-icons'],
    ]) {
      const destination = path.join(snapshotDirectory, directory)
      await mkdir(destination)
      if (name === ICONS && iconsBaseline) {
        execFileSync('tar', ['-xzf', iconsBaseline.tarball, '--strip-components=1', '-C', destination])
        continue
      }
      const packDirectory = path.join(temporaryRoot, `pack-${directory}`)
      await mkdir(packDirectory)
      execFileSync('pnpm', ['--filter', name, 'pack', '--pack-destination', packDirectory], {
        cwd: checkout,
        stdio: 'inherit',
      })
      const tarballs = (await readdir(packDirectory)).filter((file) => file.endsWith('.tgz'))
      if (tarballs.length !== 1) throw new Error(`${name} isolated pack produced ${tarballs.length} tarballs`)
      execFileSync('tar', ['-xzf', path.join(packDirectory, tarballs[0]), '--strip-components=1', '-C', destination], {
        stdio: 'inherit',
      })
    }
    return { temporaryRoot, checkout, snapshotDirectory }
  } catch (error) {
    runGit(['worktree', 'remove', '--force', checkout], root)
    await rm(temporaryRoot, { recursive: true, force: true })
    throw error
  }
}

export async function createIsolatedSnapshotPair({ root = ROOT, baseRevision, headRevision, iconsBaseline }) {
  const created = []
  try {
    const base = await createIsolatedSnapshot({ root, revision: baseRevision })
    created.push(base)
    const head = await createIsolatedSnapshot({ root, revision: headRevision, iconsBaseline })
    created.push(head)
    return {
      baseDirectory: base.snapshotDirectory,
      headDirectory: head.snapshotDirectory,
      async cleanup() {
        for (const item of created) {
          runGit(['worktree', 'remove', '--force', item.checkout], root)
          await rm(item.temporaryRoot, { recursive: true, force: true })
        }
      },
    }
  } catch (error) {
    for (const item of created) {
      runGit(['worktree', 'remove', '--force', item.checkout], root)
      await rm(item.temporaryRoot, { recursive: true, force: true })
    }
    throw error
  }
}

export async function createIsolatedImpactSnapshots({ root = ROOT, baseRevisions, headRevision, iconsBaseline }) {
  const created = new Map()
  const snapshotFor = async (revision, pinned) => {
    const key = pinned ? revision + ':pinned-icons' : revision
    if (!created.has(key)) created.set(key, await createIsolatedSnapshot({ root, revision, iconsBaseline: pinned }))
    return created.get(key)
  }
  try {
    const head = await snapshotFor(headRevision, iconsBaseline)
    const baseDirectories = {}
    for (const packageName of PUBLIC_PACKAGES) {
      const revision = baseRevisions[packageName]
      if (!revision) throw new Error(`missing isolated baseline for ${packageName}`)
      // For UI-only releases the published Icons tarball is both the baseline and the runtime dependency.
      baseDirectories[packageName] =
        iconsBaseline && packageName === ICONS
          ? head.snapshotDirectory
          : (await snapshotFor(revision)).snapshotDirectory
    }
    return {
      baseDirectories,
      headDirectory: head.snapshotDirectory,
      async cleanup() {
        for (const item of [...created.values()].reverse()) {
          runGit(['worktree', 'remove', '--force', item.checkout], root)
          await rm(item.temporaryRoot, { recursive: true, force: true })
        }
      },
    }
  } catch (error) {
    for (const item of [...created.values()].reverse()) {
      runGit(['worktree', 'remove', '--force', item.checkout], root)
      await rm(item.temporaryRoot, { recursive: true, force: true })
    }
    throw error
  }
}

async function revisionText(root, revision, file) {
  return revision === WORKTREE ? readFile(path.join(root, file), 'utf8') : runGit(['show', `${revision}:${file}`], root)
}

async function optionalRevisionJson(root, revision, file) {
  if (revision !== WORKTREE) {
    if (!runGit(['ls-tree', '--name-only', revision, '--', file], root).trim()) return undefined
  } else {
    try {
      await stat(path.join(root, file))
    } catch (error) {
      if (error.code === 'ENOENT') return undefined
      throw error
    }
  }
  return JSON.parse(await revisionText(root, revision, file))
}

export async function computeReleaseImpact({
  root = ROOT,
  baseRevision,
  baseRevisions,
  headRevision = WORKTREE,
  baseSnapshotDirectory,
  baseSnapshotDirectories,
  headSnapshotDirectory,
  declaredSetOverride,
  expectedVersions = {},
  pinnedIcons,
  resolveBaseline = resolveCompatibilityBaseline,
}) {
  const resolvedBaseRevisions = Object.fromEntries(
    PUBLIC_PACKAGES.map((packageName) => [packageName, baseRevisions?.[packageName] ?? baseRevision]),
  )
  if (Object.values(resolvedBaseRevisions).some((revision) => !revision))
    throw new Error('a base revision is required for every public package')
  const revisions = {
    baseByPackage: resolvedBaseRevisions,
    head: headRevision,
  }
  const snapshots = {}
  try {
    for (const [name, paths] of Object.entries(SNAPSHOTS)) {
      snapshots[name] = {
        base: await snapshotHash({
          root,
          revision: resolvedBaseRevisions[PUBLIC_PACKAGES[0]],
          paths,
        }),
        head: await snapshotHash({ root, revision: headRevision, paths }),
      }
    }
    snapshots.changesets = {
      base: await snapshotHash({
        root,
        revision: resolvedBaseRevisions[PUBLIC_PACKAGES[0]],
        paths: ['.changeset'],
      }),
      head: await snapshotHash({
        root,
        revision: headRevision,
        paths: ['.changeset'],
      }),
    }
  } catch (error) {
    return {
      schemaId: 'yakit-ui-release-impact/v1',
      status: 'BLOCK',
      reason: `impact evidence is inconclusive: ${error.message}`,
      revisions,
      observedSet: [],
      declaredSet: [],
      impactProbeSet: [],
    }
  }

  let packageSnapshots
  try {
    if ((!baseSnapshotDirectory && !baseSnapshotDirectories) || !headSnapshotDirectory)
      throw new Error(
        'base/head package snapshots are required; use --build-isolated or provide both snapshot directories',
      )
    packageSnapshots = await comparePackageSnapshots({
      baseDirectory: baseSnapshotDirectory,
      baseDirectories: baseSnapshotDirectories,
      headDirectory: headSnapshotDirectory,
      expectedVersions,
    })
  } catch (error) {
    return {
      schemaId: 'yakit-ui-release-impact/v1',
      status: 'BLOCK',
      reason: `package impact evidence is inconclusive: ${error.message}`,
      revisions,
      observedSet: [],
      declaredSet: [],
      impactProbeSet: [],
      snapshots,
    }
  }
  // Keep the source evidence for unshipped Icons changes without having to build them.
  const deferredIconsChanges =
    pinnedIcons &&
    runGit(
      ['diff', '--name-only', resolvedBaseRevisions[ICONS], headRevision, '--', 'packages/yakit-ui-icons'],
      root,
    ).trim()
  const observedSet = PUBLIC_PACKAGES.filter(
    (name) =>
      (name === ICONS && deferredIconsChanges) ||
      stableJson(packageSnapshots[name].base) !== stableJson(packageSnapshots[name].head),
  )
  let declaredSet
  try {
    declaredSet = declaredSetOverride
      ? PUBLIC_PACKAGES.filter((name) => declaredSetOverride.includes(name))
      : declaredPackagesFromChangesets(
          await changedChangesetDocuments({
            root,
            baseRevision: resolvedBaseRevisions[PUBLIC_PACKAGES[0]],
            headRevision,
          }),
        )
  } catch (error) {
    return {
      schemaId: 'yakit-ui-release-impact/v1',
      status: 'BLOCK',
      reason: `declared release evidence is inconclusive: ${error.message}`,
      revisions,
      observedSet,
      declaredSet: [],
      impactProbeSet: [],
      snapshots,
    }
  }
  let status = exactSet(observedSet, declaredSet) ? 'PASS' : 'BLOCK'
  let deferralReason
  let deferredImpact
  const toolchainIdentity = {
    node: process.version,
    pnpm: execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim(),
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
    },
  }
  const impactProbeSet = []
  for (const packageName of observedSet) {
    const packageBaseRevision = runGit(['rev-parse', `${resolvedBaseRevisions[packageName]}^{commit}`], root).trim()
    const [baseInputs, headInputs] = await Promise.all([
      releaseInputHashes({ root, revision: packageBaseRevision, packageName }),
      releaseInputHashes({ root, revision: headRevision, packageName }),
    ])
    const {
      sourceHash: baseSourceHash,
      lockHash: baseLockHash,
      toolchainHash: baseToolchainHash,
      configHash: baseConfigHash,
    } = baseInputs
    const {
      sourceHash: headSourceHash,
      lockHash: headLockHash,
      toolchainHash: headToolchainHash,
      configHash: headConfigHash,
    } = headInputs
    const sourcePair = { base: baseSourceHash, head: headSourceHash }
    impactProbeSet.push({
      package: packageName,
      kind: 'impact-probe',
      nonPublishable: true,
      baseRevision: packageBaseRevision,
      headRevision,
      sourceHash: sha256(stableJson(sourcePair)),
      baseSourceHash,
      headSourceHash,
      lockHash: sha256(stableJson({ base: baseLockHash, head: headLockHash })),
      baseLockHash,
      headLockHash,
      toolchainHash: sha256(stableJson({ base: baseToolchainHash, head: headToolchainHash })),
      baseToolchainHash,
      headToolchainHash,
      configHash: sha256(stableJson({ base: baseConfigHash, head: headConfigHash })),
      baseConfigHash,
      headConfigHash,
      packageSnapshotHashes: {
        base: packageSnapshots[packageName].base.contentHash,
        head: packageSnapshots[packageName].head.contentHash,
      },
      toolchainIdentity,
      toolchainIdentityHash: sha256(stableJson(toolchainIdentity)),
      snapshotHash: sha256(
        stableJson({
          packageName,
          baseRevision: packageBaseRevision,
          headRevision,
          packageSnapshots: packageSnapshots[packageName],
          sourcePair,
        }),
      ),
    })
  }
  try {
    const recorded = declaredSetOverride && (await optionalRevisionJson(root, headRevision, scopeFile))
    if (recorded) {
      const releases = declaredSet.map((name) => ({ name, version: expectedVersions[name] }))
      assertRecordedReleaseScope(recorded, releases)
      // A non-releasing workspace may accumulate changes until it has its own changeset.
      // Bind that probe to the exact published counterpart used by consumer verification.
      if (releases.length === 1 && observedSet.length === 2) {
        const counterpart = PUBLIC_PACKAGES.find((name) => name !== releases[0].name)
        const identity =
          counterpart === ICONS && pinnedIcons ? pinnedIcons : (await resolveBaseline(counterpart, 'latest')).identity
        const { version, integrity, sha256 } = identity
        const baseRevision = runGit(['rev-parse', `${resolvedBaseRevisions[counterpart]}^{commit}`], root).trim()
        const policy = {
          schemaId: 'yakit-ui-release-deferral/v2',
          releases,
          deferred: [
            {
              package: counterpart,
              version,
              integrity,
              sha256,
              baseRevision,
              distTag: 'latest',
              reason: 'The consumed changesets selected only the other workspace package.',
              followUpPath: 'docs/releasing-yakit-ui.md',
            },
          ],
        }
        const probes = impactProbeSet.filter((probe) => probe.package === counterpart)
        deferredImpact = buildDeferredImpact(policy, probes)
        validateDeferredImpact(deferredImpact, { releases, headRevision })
        const file = `packages/${counterpart.split('/').at(-1)}/package.json`
        const baseline = JSON.parse(await revisionText(root, baseRevision, file))
        if (baseline.version !== version)
          throw new Error(`published ${counterpart} baseline version differs from its release tag`)
        if (!(await revisionText(root, headRevision, policy.deferred[0].followUpPath)).trim())
          throw new Error('deferred package follow-up record is empty')
        status = 'PASS'
      }
    }
  } catch (error) {
    status = 'BLOCK'
    deferredImpact = undefined
    deferralReason = `release deferral rejected: ${error.message}`
  }
  return {
    schemaId: 'yakit-ui-release-impact/v1',
    status,
    reason:
      status === 'PASS'
        ? deferredImpact
          ? 'observed changes are released or explicitly deferred'
          : 'observed and declared release sets match'
        : (deferralReason ??
          `observed ${JSON.stringify(observedSet)} does not exactly match declared ${JSON.stringify(declaredSet)}`),
    revisions,
    observedSet,
    declaredSet,
    impactProbeSet,
    snapshots,
    packageSnapshots,
    ...(deferredImpact ? { deferredImpact } : {}),
    toolchainIdentity,
  }
}

export function impactProbesForRelease(result, releaseSet) {
  assertImpactOutputPublishSafe(result)
  if (result?.schemaId !== 'yakit-ui-release-impact/v1') throw new Error('unsupported release impact schema')
  if (result.status !== 'PASS') throw new Error(`release impact gate blocked: ${result.reason ?? 'unknown'}`)
  if (!result.deferredImpact && !exactSet(result.observedSet, releaseSet))
    throw new Error('observedSet does not exactly match the packed release set')
  if (!exactSet(result.declaredSet, releaseSet))
    throw new Error('declaredSet does not exactly match the packed release set')
  const deferredSet = result.deferredImpact?.policy.deferred.map((item) => item.package) ?? []
  if (result.deferredImpact) {
    validateDeferredImpact(result.deferredImpact, {
      headRevision: result.revisions.head,
    })
    if (
      !exactSet(
        result.deferredImpact.policy.releases.map((item) => item.name),
        releaseSet,
      )
    )
      throw new Error('deferral release set does not match packed release set')
    const deferredProbes = result.impactProbeSet.filter((item) => deferredSet.includes(item.package))
    if (stableJson(deferredProbes) !== stableJson(result.deferredImpact.probes))
      throw new Error('deferred impact probes do not match observed evidence')
  }
  const expectedObserved = PUBLIC_PACKAGES.filter((name) => [...releaseSet, ...deferredSet].includes(name))
  if (!exactSet(result.observedSet, expectedObserved))
    throw new Error('observedSet does not exactly match released and deferred packages')
  if (
    !exactSet(
      result.impactProbeSet.map((item) => item.package),
      expectedObserved,
    )
  )
    throw new Error('impactProbeSet does not exactly match observed packages')
  return result.impactProbeSet.filter((item) => releaseSet.includes(item.package))
}

async function main() {
  const args = process.argv.slice(2)
  const value = (name, fallback) => {
    const index = args.indexOf(name)
    return index === -1 ? fallback : args[index + 1]
  }
  const output = value('--output', process.env.RELEASE_IMPACT_OUTPUT)
  if (!output) throw new Error('--output or RELEASE_IMPACT_OUTPUT is required')
  let baseRevision = value('--base', process.env.RELEASE_BASE_REVISION)
  const headRevision = value('--head', process.env.RELEASE_HEAD_REVISION ?? WORKTREE)
  const publishPlanPath = value('--publish-plan', process.env.RELEASE_PUBLISH_PLAN)
  const publishPlan = publishPlanPath ? JSON.parse(await readFile(path.resolve(publishPlanPath), 'utf8')) : undefined
  const declaredSetOverride = publishPlan ? releaseSetFromPublishPlan(publishPlan) : undefined
  const expectedVersions = publishPlan ? releaseVersionsFromPublishPlan(publishPlan) : {}
  const baseRevisions = args.includes('--from-release-tags') ? await resolveReleaseImpactBaselines() : undefined
  if (!baseRevision && baseRevisions) baseRevision = baseRevisions[PUBLIC_PACKAGES[0]]
  const uiOnly = declaredSetOverride?.length === 1 && declaredSetOverride[0] === UI
  const iconsBaseline =
    uiOnly && args.includes('--build-isolated')
      ? await freezeIconsBaseline(path.dirname(path.resolve(output)))
      : undefined
  if (iconsBaseline && baseRevisions) baseRevisions[ICONS] = ICONS + '@' + iconsBaseline.identity.version
  let isolated
  try {
    if (args.includes('--build-isolated')) {
      isolated = baseRevisions
        ? await createIsolatedImpactSnapshots({
            baseRevisions,
            headRevision,
            iconsBaseline,
          })
        : await createIsolatedSnapshotPair({
            baseRevision,
            headRevision,
            iconsBaseline,
          })
    }
    const result = assertImpactOutputPublishSafe(
      await computeReleaseImpact({
        baseRevision,
        baseRevisions,
        headRevision,
        baseSnapshotDirectory:
          isolated?.baseDirectory ?? value('--base-snapshot-dir', process.env.RELEASE_BASE_SNAPSHOT_DIR),
        baseSnapshotDirectories: isolated?.baseDirectories,
        headSnapshotDirectory:
          isolated?.headDirectory ?? value('--head-snapshot-dir', process.env.RELEASE_HEAD_SNAPSHOT_DIR),
        declaredSetOverride,
        expectedVersions,
        pinnedIcons: iconsBaseline?.identity,
      }),
    )
    await mkdir(path.dirname(path.resolve(output)), { recursive: true })
    await writeFile(path.resolve(output), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' })
    console.log(JSON.stringify(result, null, 2))
    if (result.status !== 'PASS') process.exitCode = 1
  } finally {
    await isolated?.cleanup()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await main()
}
