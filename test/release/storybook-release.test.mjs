import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  checkedFile,
  documentationPlan,
  storybookAppManifest,
  UI,
  ICONS,
} from '../../scripts/release/storybook-release.mjs'

for (const batch of [[UI], [ICONS], [UI, ICONS]]) {
  test(`prepare the verified Storybook version pair for ${batch.join(' + ')}`, async (t) => {
    const folder = await mkdtemp(path.join(tmpdir(), 'storybook-assets-'))
    t.after(() => rm(folder, { recursive: true, force: true }))
    const packages = [
      { name: UI, version: '1.2.3' },
      { name: ICONS, version: '4.5.6' },
    ]
    const manifest = {
      releases: packages
        .filter((p) => batch.includes(p.name))
        .map((p) => ({ ...p, tarball: { integrity: 'verified' } })),
      compatibilityBaselineSet: packages
        .filter((p) => !batch.includes(p.name))
        .map((p) => ({
          package: p.name,
          version: p.version,
          integrity: 'verified',
        })),
    }
    const { pair, filename } = documentationPlan(manifest)
    assert.deepEqual(
      pair.map(({ name, version, released }) => ({ name, version, released })),
      packages.map((p) => ({ ...p, released: batch.includes(p.name) })),
    )
    assert.equal(filename, 'storybook-ui-1.2.3-icons-4.5.6.zip')
    const zip = Buffer.from('verified archive')
    const sha256 = createHash('sha256').update(zip).digest('hex')
    await writeFile(path.join(folder, filename), zip)
    assert.equal(await checkedFile(folder, filename, sha256), path.join(folder, filename))
    await writeFile(path.join(folder, filename), 'changed')
    await assert.rejects(checkedFile(folder, filename, sha256), /checksum mismatch/)
  })
}

test('pins the published UI baseline to the candidate Icons tarball for Icons-only releases', () => {
  const pair = [
    { name: UI, version: '0.3.0', released: false },
    { name: ICONS, version: '0.3.7', released: true },
  ]
  assert.deepEqual(storybookAppManifest(pair), {
    name: 'offline-storybook',
    private: true,
    type: 'module',
    overrides: { [ICONS]: '$' + ICONS },
  })
})

for (const released of [[UI], [UI, ICONS]]) {
  test(`keeps the Icons dependency untouched when UI is released with ${released.join(' + ')}`, () => {
    const pair = [
      { name: UI, version: '0.3.1', released: true },
      { name: ICONS, version: '0.3.7', released: released.includes(ICONS) },
    ]
    assert.deepEqual(storybookAppManifest(pair), {
      name: 'offline-storybook',
      private: true,
      type: 'module',
    })
  })
}
