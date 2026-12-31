import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'

const VERSION_ONLY_MANIFEST_PATTERN = /^packages\/yakit-ui(?:-icons)?\/package\.json$/

const empty = () => ({
  icons: false,
  icon_build: false,
  ui: false,
  integration: false,
  storybook: false,
  release_tools: false,
  isolation: false,
  platforms: false,
})
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function resolveDiffBase(base, head = 'HEAD', { pullRequest = false, git = execFileSync } = {}) {
  if (!base || /^0+$/.test(base)) return null
  try {
    if (pullRequest)
      return git('git', ['merge-base', base, head], {
        encoding: 'utf8',
      }).trim()
    return base
  } catch {
    return null
  }
}

export function isVersionOnlyPackageManifest(file, base, head = 'HEAD', { git = execFileSync } = {}) {
  const normalized = String(file ?? '').replaceAll('\\', '/')
  if (!VERSION_ONLY_MANIFEST_PATTERN.test(normalized) || !base || /^0+$/.test(base)) return false
  try {
    const before = JSON.parse(git('git', ['show', `${base}:${normalized}`], { encoding: 'utf8' }))
    const after = JSON.parse(git('git', ['show', `${head}:${normalized}`], { encoding: 'utf8' }))
    if (!isPlainObject(before) || !isPlainObject(after)) return false
    if (typeof before.version !== 'string' || typeof after.version !== 'string' || before.version === after.version)
      return false
    return isDeepStrictEqual({ ...before, version: null }, { ...after, version: null })
  } catch {
    return false
  }
}

export function detectVersionOnlyPackageManifests(paths, base, head = 'HEAD', { git = execFileSync } = {}) {
  const matched = new Set()
  if (!Array.isArray(paths) || !base || /^0+$/.test(base)) return matched
  for (const raw of paths) {
    const file = String(raw ?? '').replaceAll('\\', '/')
    if (VERSION_ONLY_MANIFEST_PATTERN.test(file) && isVersionOnlyPackageManifest(file, base, head, { git })) {
      matched.add(file)
    }
  }
  return matched
}

export function classify(paths, { versionOnlyFiles = new Set() } = {}) {
  const flags = empty()
  const normalizedVersionOnly = new Set([...versionOnlyFiles].map((item) => String(item ?? '').replaceAll('\\', '/')))
  const all = () =>
    Object.keys(flags).forEach((key) => {
      flags[key] = true
    })
  for (const raw of paths) {
    const file = raw.replaceAll('\\', '/')
    if (
      file === '.github/workflows/release-notify.yml' ||
      file === '.prettierrc' ||
      file === '.gitignore' ||
      file === '.gitattributes' ||
      file.startsWith('scripts/ci/') ||
      file.startsWith('test/ci/')
    )
      continue
    if (file === 'LICENSE') {
      flags.release_tools = true
      continue
    }
    if (file.startsWith('.agents/skills/sync-icon-sources/')) {
      flags.icons = true
      continue
    }
    if (file.startsWith('storybook/')) {
      flags.storybook = flags.integration = true
      if (file.startsWith('storybook/test/') || file === 'storybook/serve.mjs') flags.release_tools = true
      continue
    }
    if (
      /\.md$/.test(file) &&
      !file.startsWith('.changeset/') &&
      !file.includes('/src/') &&
      !file.includes('/.storybook/')
    )
      continue
    if (VERSION_ONLY_MANIFEST_PATTERN.test(file) && normalizedVersionOnly.has(file)) {
      flags.release_tools = true
      continue
    }
    // Release contracts also inspect package manifests and type-test configuration.
    if (/^packages\/yakit-ui(?:-icons)?\/(?:package\.json$|tsconfig[^/]*\.json$|test\/types\/)/.test(file))
      flags.release_tools = true
    if (
      file.startsWith('packages/yakit-ui-icons/') ||
      file.startsWith('scripts/icons/') ||
      file.startsWith('test/icons/')
    ) {
      const isTest = file.includes('/test/') || file.startsWith('test/')
      const isTypeContract = /^packages\/yakit-ui-icons\/test\/types\//.test(file)
      flags.icons = true
      if (!isTest || isTypeContract) flags.integration = true
      const artwork =
        file === 'packages/yakit-ui-icons/catalog/index.html' ||
        /^packages\/yakit-ui-icons\/(?:src\/.*\.svg|config\/icon-sources\/(?:[^/]+\.json|svg\/[^/]+\/[^/]+\.svg|evidence\/[^/]+\/[^/]+\.json)|src\/(?:outline|solid|colorful|oldicon)\/index\.tsx|src\/colorful\/catalog\.ts|src\/figmaNameCatalog\.ts|config\/iconStrokeContract\.generated\.ts)$/.test(
          file,
        )
      const needsPlatform =
        file.startsWith('scripts/icons/') ||
        /^packages\/yakit-ui-icons\/(?:scripts\/|config\/|package\.json$|vite\.config\.ts$|vitest[^/]*\.config\.ts$|tsconfig[^/]*\.json$)/.test(
          file,
        )
      if (!artwork) {
        if (!isTest && needsPlatform) flags.platforms = true
        if (!isTest) flags.ui = flags.storybook = true
      }
      if (
        /^(?:scripts\/icons\/verify-isolation\.mjs|packages\/yakit-ui-icons\/(?:package\.json|vite\.config\.ts|tsconfig.*|config\/|scripts\/|src\/index\.tsx))/.test(
          file,
        ) &&
        !artwork
      )
        flags.isolation = true
    } else if (file.startsWith('packages/yakit-ui/')) {
      flags.ui = flags.integration = true
      if (!file.startsWith('packages/yakit-ui/test/')) flags.storybook = true
      if (file.includes('/scripts/release/') || file.includes('/test/release/')) flags.release_tools = true
    } else if (
      file === '.github/workflows/publish.yml' ||
      file.startsWith('scripts/release/') ||
      file.startsWith('test/release/')
    ) {
      flags.release_tools = true
    } else if (file.startsWith('test/auto-import/')) {
      flags.integration = true
    } else if (/^\.changeset\/(?:[^/]+\.md|release-[^/]+\.json)$/.test(file)) {
      flags.release_tools = true
    } else if (file.startsWith('.changeset/')) {
      flags.release_tools = flags.integration = flags.storybook = true
    } else all() // Unknown inputs cannot silently skip checks.
  }
  flags.icon_build = flags.icons || flags.ui || flags.integration
  return flags
}
export function changedPaths(base, head = 'HEAD', { pullRequest = false, git = execFileSync } = {}) {
  const diffBase = resolveDiffBase(base, head, { pullRequest, git })
  if (!diffBase) return null
  try {
    return git('git', ['diff', '--name-only', '--no-renames', '-z', diffBase, head], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
  } catch {
    return null
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const head = process.env.CI_HEAD || 'HEAD'
  const diffBase = resolveDiffBase(process.env.CI_BASE, head, {
    pullRequest: process.env.CI_EVENT === 'pull_request',
  })
  const files = diffBase ? changedPaths(diffBase, head, { pullRequest: false }) : null
  const versionOnlyFiles = files ? detectVersionOnlyPackageManifests(files, diffBase, head) : new Set()
  const result = classify(files ?? ['unknown-input'], { versionOnlyFiles })
  console.log(JSON.stringify({ files, versionOnlyFiles: [...versionOnlyFiles], checks: result }, null, 2))
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(result)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    )
}
