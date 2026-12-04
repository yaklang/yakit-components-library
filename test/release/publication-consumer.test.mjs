import assert from 'node:assert/strict'
import test from 'node:test'

import { createPublicationOutbox, validatePublicationOutbox } from '../../scripts/release/publication-consumer.mjs'

const manifest = {
  repository: 'yaklang/yakit-components-library',
  workflowCommitSha: 'a'.repeat(40),
  runId: '42',
  packArtifact: { id: '7' },
  releases: [
    {
      name: '@yakit-libs/yakit-ui',
      version: '2.0.0',
      identity: '@yakit-libs/yakit-ui@2.0.0',
      distTag: 'latest',
      tarball: {
        filename: 'yakit-libs-yakit-ui-2.0.0.tgz',
        sha256: 'b'.repeat(64),
        integrity: `sha512-${Buffer.from('fixture').toString('base64')}`,
        packedBytes: 123,
      },
    },
  ],
}

test('immutable publication outbox binds exact tarball identity', () => {
  const outbox = createPublicationOutbox(manifest)
  assert.doesNotThrow(() => validatePublicationOutbox(outbox, manifest))
  outbox.records[Object.keys(outbox.records)[0]].payload.sha256 = 'c'.repeat(64)
  assert.throws(() => validatePublicationOutbox(outbox, manifest), /publication outbox record/)
})
