import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  freezeIconsBaseline,
  installIconsBaseline,
  readIconsBaseline,
} from '../../scripts/release/compatibility-baseline.mjs'
import { ICONS, UI } from '../../scripts/release/storybook-release.mjs'

test('UI packs an exact registry dependency and verification reuses the original bytes even if latest moves', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'ui-icons-pin-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  async function manifest(dir, data) {
    await mkdir(path.join(root, dir), { recursive: true })
    await writeFile(path.join(root, dir, 'package.json'), JSON.stringify(data))
  }
  await manifest('.', { name: 'release-test', private: true })
  await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
  await manifest('packages/yakit-ui', { name: UI, version: '2.0.0', dependencies: { [ICONS]: 'workspace:*' } })
  await manifest('packages/yakit-ui-icons', { name: ICONS, version: '0.3.9' })
  await manifest('package', { name: ICONS, version: '0.3.5', main: 'index.js' })
  await writeFile(path.join(root, 'package/index.js'), 'module.exports = "from npm"\n')
  const bytes = execFileSync('tar', ['-czf', '-', 'package'], { cwd: root })
  const tarballUrl = 'https://registry.npmjs.org/icons.tgz'
  const metadata = {
    'dist-tags': { latest: '0.3.5' },
    versions: {
      '0.3.5': {
        dist: { tarball: tarballUrl, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') },
      },
    },
  }
  const lookup = t.mock.method(globalThis, 'fetch', async (url) =>
    String(url) === tarballUrl ? new Response(bytes) : Response.json(metadata),
  )
  const evidence = path.join(root, 'evidence')
  const candidate = await freezeIconsBaseline(evidence)
  metadata['dist-tags'].latest = '0.3.6'
  await installIconsBaseline(root, candidate)
  assert.equal(
    execFileSync(process.execPath, ['-p', 'require("@yakit-libs/yakit-ui-icons")'], {
      cwd: path.join(root, 'packages/yakit-ui'),
      encoding: 'utf8',
    }).trim(),
    'from npm',
  )
  const packDir = path.join(root, 'out')
  await mkdir(packDir)
  execFileSync('pnpm', ['--filter', UI, 'pack', '--pack-destination', packDir], { cwd: root })
  const packed = JSON.parse(
    execFileSync('tar', ['-xOzf', path.join(packDir, 'yakit-libs-yakit-ui-2.0.0.tgz'), 'package/package.json']),
  )
  const saved = await readIconsBaseline(evidence)
  assert.equal(packed.dependencies[ICONS], saved.identity.version)
  assert.deepEqual(saved.bytes, bytes)
  assert.equal(lookup.mock.callCount(), 2)
  assert.equal(JSON.parse(await readFile(path.join(root, 'packages/yakit-ui-icons/package.json'))).version, '0.3.9')
  await writeFile(saved.tarball, 'damaged')
  await assert.rejects(readIconsBaseline(evidence), /integrity mismatch/)
})
