import { createHash } from 'node:crypto'

function stableJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('outbox payload must contain finite JSON numbers')
    return JSON.stringify(value)
  }
  if (!value || typeof value !== 'object') throw new Error('outbox payload must contain only JSON values')
  if (ancestors.has(value)) throw new Error('outbox payload must not be cyclic')
  const nextAncestors = new Set(ancestors).add(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item, nextAncestors)).join(',')}]`
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error('outbox payload must contain only plain JSON objects')
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key], nextAncestors)}`)
    .join(',')}}`
}

export function payloadHash(payload) {
  return createHash('sha256').update(stableJson(payload)).digest('hex')
}

export function createOutboxRecord({ operation, packageName, version, payload = {} }) {
  const key = `${operation}:${packageName}@${version}`
  const hash = payloadHash(payload)
  return {
    id: key,
    eventId: key,
    idempotencyKey: key,
    operation,
    packageName,
    version,
    payload,
    payloadHash: hash,
    status: 'PENDING',
    revision: 0,
  }
}
