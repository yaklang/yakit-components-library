import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ICONS, UI } from './storybook-release.mjs'
import { stableVersion } from './stable-version.mjs'

export async function resolveCompatibilityBaseline(packageName, distTag) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok)
    throw new Error(`counterpart baseline lookup for ${packageName} failed with HTTP ${response.status}`)
  const metadata = await response.json()
  const version = metadata['dist-tags']?.[distTag]
  if (!version)
    throw new Error(`counterpart baseline ${packageName} has no ${distTag} dist-tag; no implicit fallback is allowed`)
  const published = metadata.versions?.[version]
  const resolved = published?.dist?.tarball
  const integrity = published?.dist?.integrity
  if (!resolved || !integrity)
    throw new Error(`counterpart baseline ${packageName}@${version} has incomplete registry identity`)
  const url = new URL(resolved)
  if (url.origin !== 'https://registry.npmjs.org') throw new Error('invalid registry tarball origin')
  const tarball = await fetch(url, { redirect: 'error' })
  if (!tarball.ok) throw new Error(`counterpart baseline download failed with HTTP ${tarball.status}`)
  const bytes = Buffer.from(await tarball.arrayBuffer())
  if (integrity !== `sha512-${createHash('sha512').update(bytes).digest('base64')}`)
    throw new Error('counterpart registry integrity mismatch')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const filename = `baseline-${packageName.split('/').at(-1)}-${version}.tgz`
  return {
    bytes,
    identity: {
      package: packageName,
      version,
      distTag,
      resolved,
      integrity,
      sha256,
      filename,
      packedBytes: bytes.length,
      cacheKey: `${packageName}@${version}:${sha256}`,
    },
  }
}

// The impact job records the actual npm bytes separately from the publishable tarballs.
export async function freezeIconsBaseline(directory) {
  const { identity, bytes } = await resolveCompatibilityBaseline(ICONS, 'latest')
  if (!stableVersion.test(identity.version)) throw Error('Icons latest 必须指向正式版本')
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, identity.filename), bytes)
  await writeFile(path.join(directory, 'icons-baseline.json'), JSON.stringify(identity, null, 2) + '\n')
  return { identity, bytes, tarball: path.resolve(directory, identity.filename) }
}

export async function readIconsBaseline(directory) {
  const identity = JSON.parse(await readFile(path.join(directory, 'icons-baseline.json'), 'utf8'))
  if (
    identity.package !== ICONS ||
    identity.distTag !== 'latest' ||
    !stableVersion.test(identity.version) ||
    identity.filename !== `baseline-yakit-ui-icons-${identity.version}.tgz`
  )
    throw Error('Invalid pinned Icons baseline')
  const tarball = path.resolve(directory, identity.filename)
  const bytes = await readFile(tarball)
  if (
    identity.packedBytes !== bytes.length ||
    createHash('sha256').update(bytes).digest('hex') !== identity.sha256 ||
    identity.integrity !== 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  )
    throw Error('Pinned Icons tarball integrity mismatch')
  return { identity, bytes, tarball }
}

// Only run in the release runner or a disposable worktree. pnpm installs the
// verified tarball with the UI's peers; consumers get its exact public version.
export async function installIconsBaseline(root, { identity, tarball }) {
  const ui = path.join(root, 'packages/yakit-ui')
  const manifestFile = path.join(ui, 'package.json')
  const original = await readFile(manifestFile, 'utf8')
  const manifest = JSON.parse(original)
  if (manifest.name !== UI || !manifest.dependencies?.[ICONS]) throw Error('Missing UI workspace dependency on Icons')
  const setDependency = (value) => {
    manifest.dependencies[ICONS] = value
    return writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
  }
  try {
    await setDependency('file:' + tarball)
    execFileSync('pnpm', ['--filter', UI, 'install', '--no-frozen-lockfile', '--ignore-scripts', '--prefer-offline'], {
      cwd: root,
      stdio: 'inherit',
    })
    const installed = await realpath(path.join(ui, 'node_modules', ICONS))
    const pkg = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'))
    if (
      installed === (await realpath(path.join(root, 'packages/yakit-ui-icons'))) ||
      pkg.name !== ICONS ||
      pkg.version !== identity.version
    )
      throw Error('UI did not resolve the pinned npm Icons package')
    await setDependency(identity.version)
  } catch (error) {
    await writeFile(manifestFile, original)
    throw error
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (!process.argv[2]) throw Error('Usage: compatibility-baseline.mjs <baseline-directory>')
  await installIconsBaseline(process.cwd(), await readIconsBaseline(process.argv[2]))
}
