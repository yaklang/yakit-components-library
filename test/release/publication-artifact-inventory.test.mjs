import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { downloadPublicationArtifacts } from '../../scripts/release/download-publication-artifacts.mjs'

const repository = 'yaklang/yakit-components-library'
const digest = (character) => `sha256:${character.repeat(64)}`

test('exact artifact download failure and digest mismatch block', async () => {
  const outputRoot = await mkdtemp(path.join(tmpdir(), 'publication-download-'))
  const inventory = {
    schemaId: 'yakit-ui-publication-artifact-inventory/v1',
    repository,
    artifacts: [
      {
        id: '101',
        name: 'yakit-ui-publish-intent-42-1',
        digest: digest('a'),
      },
    ],
  }
  await assert.rejects(
    () =>
      downloadPublicationArtifacts({
        inventory,
        outputRoot,
        repository,
        token: 'fixture',
        request: async () => ({ ok: false, status: 503 }),
        extract: async () => assert.fail('must not extract'),
      }),
    /download failed with HTTP 503/,
  )
  await assert.rejects(
    () =>
      downloadPublicationArtifacts({
        inventory,
        outputRoot,
        repository,
        token: 'fixture',
        request: async () => ({
          ok: true,
          arrayBuffer: async () => Buffer.from('wrong'),
        }),
        extract: async () => assert.fail('must not extract'),
      }),
    /digest mismatch/,
  )
})
