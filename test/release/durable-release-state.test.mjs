import assert from 'node:assert/strict'
import test from 'node:test'

import { payloadHash } from '../../scripts/release/durable-release-state.mjs'

test('payload hash is key-order stable and rejects values JSON cannot preserve', () => {
  assert.equal(payloadHash({ a: 1, b: [true, null] }), payloadHash({ b: [true, null], a: 1 }))
  assert.throws(() => payloadHash({ value: undefined }), /only JSON values/)
  assert.throws(() => payloadHash({ value: Number.NaN }), /finite JSON numbers/)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => payloadHash(cyclic), /must not be cyclic/)
})
