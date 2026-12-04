import { createOutboxRecord, payloadHash } from './durable-release-state.mjs'

export const PUBLICATION_OUTBOX_SCHEMA = 'yakit-ui-publication-outbox/v1'
export const PUBLICATION_STATE_SCHEMA = 'yakit-ui-publication-state/v1'
export const PUBLICATION_INVENTORY_SCHEMA = 'yakit-ui-publication-artifact-inventory/v1'

function publicationPayload(manifest, release) {
  return {
    repository: manifest.repository,
    workflowCommitSha: manifest.workflowCommitSha,
    sourceRunId: manifest.runId,
    packArtifactId: manifest.packArtifact.id,
    distTag: release.distTag,
    filename: release.tarball.filename,
    integrity: release.tarball.integrity,
    sha256: release.tarball.sha256,
    packedBytes: release.tarball.packedBytes,
  }
}

export function createPublicationOutbox(manifest) {
  const records = {}
  for (const release of manifest.releases) {
    const record = createOutboxRecord({
      operation: 'publish',
      packageName: release.name,
      version: release.version,
      payload: publicationPayload(manifest, release),
    })
    records[record.id] = record
  }
  return {
    schemaId: PUBLICATION_OUTBOX_SCHEMA,
    schemaVersion: 1,
    revision: 1,
    sourceRunId: manifest.runId,
    records,
  }
}

export function validatePublicationOutbox(outbox, manifest) {
  if (
    outbox?.schemaId !== PUBLICATION_OUTBOX_SCHEMA ||
    outbox?.schemaVersion !== 1 ||
    String(outbox?.sourceRunId) !== String(manifest.runId)
  )
    throw new Error('publication outbox identity is invalid')
  const expected = createPublicationOutbox(manifest)
  const actualKeys = Object.keys(outbox.records ?? {})
  const expectedKeys = Object.keys(expected.records)
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys))
    throw new Error('publication outbox release set mismatch')
  for (const key of expectedKeys) {
    const actual = outbox.records[key]
    const wanted = expected.records[key]
    if (
      actual?.idempotencyKey !== wanted.idempotencyKey ||
      actual?.payloadHash !== wanted.payloadHash ||
      actual?.payloadHash !== payloadHash(actual?.payload) ||
      actual?.status !== 'PENDING'
    )
      throw new Error(`publication outbox record ${key} is invalid`)
  }
  return outbox
}
