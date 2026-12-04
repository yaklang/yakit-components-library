import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import { stableVersion } from './stable-version.mjs'
import { PUBLIC_PACKAGES } from './impact-probes.mjs'

const require = createRequire(import.meta.url)
export const scopeFile = '.changeset/release-plan.json'

export async function pendingReleaseScope(directory) {
  // Recovery jobs also import the scope validator and do not install development dependencies.
  const { getReleasePlan } = await import('@changesets/get-release-plan')
  const plan = await getReleasePlan(directory)
  const selected = new Set(
    plan.changesets.flatMap(({ releases }) => releases.filter(({ type }) => type !== 'none').map(({ name }) => name)),
  )
  const releases = plan.releases
    .filter(({ type }) => type !== 'none')
    .map(({ name, newVersion }) => ({ name, version: newVersion }))
  for (const release of releases) {
    if (!stableVersion.test(release.version))
      throw new Error(`Version Packages requires a stable version for ${release.name}`)
  }
  if (
    releases.some(({ name }) => !selected.has(name) || !PUBLIC_PACKAGES.includes(name)) ||
    releases.length !== selected.size
  )
    throw new Error('Changesets version plan differs from the explicitly selected packages')
  return releases.sort((a, b) => PUBLIC_PACKAGES.indexOf(a.name) - PUBLIC_PACKAGES.indexOf(b.name))
}

export function assertRecordedReleaseScope(recorded, releases) {
  if (
    !Array.isArray(recorded) ||
    !recorded.length ||
    recorded.length !== releases.length ||
    new Set(recorded.map((r) => r.name)).size !== recorded.length ||
    recorded.some(
      (r) =>
        !PUBLIC_PACKAGES.includes(r.name) ||
        !releases.some((item) => item.name === r.name && item.version === r.version),
    )
  )
    throw new Error('Publish plan differs from the packages and versions selected by the consumed changesets')
}

export async function versionPackages(directory = process.cwd()) {
  const releases = await pendingReleaseScope(directory)
  execFileSync(process.execPath, [require.resolve('@changesets/cli/bin.js'), 'version'], {
    cwd: directory,
    stdio: 'inherit',
  })
  if (releases.length) {
    for (const { name, version } of releases) {
      const file = path.join(directory, 'packages', name.split('/')[1], 'package.json')
      if (JSON.parse(await readFile(file, 'utf8')).version !== version)
        throw new Error(`Unexpected version for ${name}`)
    }
    await writeFile(path.join(directory, scopeFile), JSON.stringify(releases, null, 2) + '\n')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2)
  const snapshot = args.some((arg) => arg.split('=')[0] === '--snapshot')
  if (args[0] === 'pre' || args[0] === 'publish' || (args[0] === 'version' && snapshot))
    throw new Error('Use a changeset and the Version Packages PR to prepare a release on main')
  if (args.length === 1 && args[0] === 'version') await versionPackages()
  else if (args.length === 1 && args[0] === 'status')
    console.log(JSON.stringify(await pendingReleaseScope(process.cwd()), null, 2))
  else execFileSync(process.execPath, [require.resolve('@changesets/cli/bin.js'), ...args], { stdio: 'inherit' })
}
