import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildUrls,
  isValidPackageName,
  main,
  parseArgv,
  parsePackageSpec,
  resolveTarget,
  syncPackageToNpmmirror,
} from '../../scripts/release/sync-npmmirror.mjs'

const ICONS = '@yakit-libs/yakit-ui-icons'
const VERSION = '0.3.9'
const INTEGRITY = 'sha512-cIDN63geNHmRdWOrAwdkIqe5qLBDqgD54K+LP6MA8vyHInXvkV1TLOiP/Xyrc+vP/Ky3W4PsWNAXzpFYdjXRdA=='

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function createLogger() {
  const entries = []
  return {
    entries,
    info: (msg) => entries.push({ level: 'info', msg }),
    warn: (msg) => entries.push({ level: 'warn', msg }),
    error: (msg) => entries.push({ level: 'error', msg }),
  }
}

function baseTarget(overrides = {}) {
  return {
    name: ICONS,
    version: VERSION,
    expectedIntegrity: INTEGRITY,
    isPrivate: false,
    registry: 'https://registry.npmjs.org/',
    mirrorRegistry: 'https://registry-direct.npmmirror.com',
    source: 'ci',
    dryRun: false,
    strict: false,
    ...overrides,
  }
}

test('validates package names, parses specs and encodes scoped URLs', () => {
  assert.equal(isValidPackageName(ICONS), true)
  assert.equal(isValidPackageName('lodash'), true)
  assert.equal(isValidPackageName(''), false)
  assert.equal(isValidPackageName('@yakit-libs/../evil'), false)
  assert.equal(isValidPackageName('@yakit-libs/bad name'), false)

  assert.deepEqual(parsePackageSpec('@yakit-libs/yakit-ui-icons@0.3.9'), { name: ICONS, version: '0.3.9' })
  assert.deepEqual(parsePackageSpec('@yakit-libs/yakit-ui-icons'), { name: ICONS, version: '' })
  assert.deepEqual(parsePackageSpec('lodash@4.17.21'), { name: 'lodash', version: '4.17.21' })

  const urls = buildUrls(ICONS, VERSION)
  assert.equal(urls.encodedName, '%40yakit-libs%2Fyakit-ui-icons')
  assert.equal(urls.upstreamVersionUrl, 'https://registry.npmjs.org/%40yakit-libs%2Fyakit-ui-icons/0.3.9')
  assert.equal(
    urls.syncTriggerUrl,
    'https://registry-direct.npmmirror.com/-/package/%40yakit-libs%2Fyakit-ui-icons/syncs?sync_upstream=true',
  )
  assert.equal(
    urls.syncTaskUrl('task123'),
    'https://registry-direct.npmmirror.com/-/package/%40yakit-libs%2Fyakit-ui-icons/syncs/task123',
  )
  assert.equal(
    urls.syncLogUrl('task123'),
    'https://registry-direct.npmmirror.com/-/package/%40yakit-libs%2Fyakit-ui-icons/syncs/task123/log',
  )
  assert.equal(urls.mirrorVersionUrl, 'https://registry-direct.npmmirror.com/%40yakit-libs%2Fyakit-ui-icons/0.3.9')
  assert.equal(urls.manualSyncPageUrl, 'https://npmmirror.com/sync/@yakit-libs/yakit-ui-icons')
})

test('skips private packages, non-official registries, dry-run and rejects invalid names without network calls', async () => {
  const neverFetch = async () => assert.fail('unexpected network request')
  const logger = createLogger()

  const privateRes = await syncPackageToNpmmirror(baseTarget({ isPrivate: true }), { fetcher: neverFetch, logger })
  assert.equal(privateRes.ok, true)
  assert.equal(privateRes.status, 'skipped')

  const customRegRes = await syncPackageToNpmmirror(baseTarget({ registry: 'https://npm.internal.example/' }), {
    fetcher: neverFetch,
    logger,
  })
  assert.equal(customRegRes.ok, true)
  assert.equal(customRegRes.status, 'skipped')

  const dryRes = await syncPackageToNpmmirror(baseTarget({ dryRun: true }), { fetcher: neverFetch, logger })
  assert.equal(dryRes.ok, true)
  assert.equal(dryRes.status, 'dry-run')

  const invalidRes = await syncPackageToNpmmirror(baseTarget({ name: 'bad name' }), { fetcher: neverFetch, logger })
  assert.equal(invalidRes.ok, false)
  assert.equal(invalidRes.status, 'invalid')
})

test('hits upstream immediately with zero sleep and confirms mirror sync on first probe with integrity check', async () => {
  const calls = []
  const sleeps = []
  const logger = createLogger()

  const res = await syncPackageToNpmmirror(baseTarget(), {
    logger,
    sleep: async (ms) => sleeps.push(ms),
    fetcher: async (url, init) => {
      calls.push(`${init.method} ${url}`)
      if (url.startsWith('https://registry.npmjs.org/')) {
        return jsonResponse({ name: ICONS, version: VERSION, dist: { integrity: INTEGRITY } })
      }
      if (init.method === 'PUT') {
        return jsonResponse({ ok: true, id: '6b35ef845b16c803b193758a', type: 'sync_package', state: 'waiting' }, 201)
      }
      return jsonResponse({ name: ICONS, version: VERSION, dist: { integrity: INTEGRITY } })
    },
  })

  assert.equal(res.ok, true)
  assert.equal(res.status, 'synced')
  assert.equal(res.probes, 1)
  assert.equal(res.taskId, '6b35ef845b16c803b193758a')
  assert.deepEqual(sleeps, [5000])
  assert.equal(calls.length, 3)
  assert.match(res.logUrl, /\/syncs\/6b35ef845b16c803b193758a\/log$/)
})

test('retries upstream up to 3 times on 404 and still triggers mirror sync even if upstream stays unavailable', async () => {
  let upstreamCalls = 0
  let putCalls = 0
  const sleeps = []
  const logger = createLogger()

  const res = await syncPackageToNpmmirror(baseTarget(), {
    logger,
    sleep: async (ms) => sleeps.push(ms),
    fetcher: async (url, init) => {
      if (url.startsWith('https://registry.npmjs.org/')) {
        upstreamCalls += 1
        return new Response(null, { status: 404 })
      }
      if (init.method === 'PUT') {
        putCalls += 1
        return jsonResponse({ ok: true, id: 'task-1', type: 'sync_package', state: 'waiting' }, 201)
      }
      return jsonResponse({ name: ICONS, version: VERSION, dist: { integrity: INTEGRITY } })
    },
  })

  assert.equal(upstreamCalls, 3)
  assert.equal(putCalls, 1)
  assert.equal(res.ok, true)
  assert.equal(res.status, 'synced')
  assert.deepEqual(sleeps, [3000, 3000, 5000])
})

test('retriggers once when task already reached terminal state while version is still 404', async () => {
  let putCalls = 0
  let mirrorGetCalls = 0
  const sleeps = []
  const logger = createLogger()

  const res = await syncPackageToNpmmirror(baseTarget(), {
    logger,
    sleep: async (ms) => sleeps.push(ms),
    fetcher: async (url, init) => {
      if (url.startsWith('https://registry.npmjs.org/')) {
        return jsonResponse({ name: ICONS, version: VERSION })
      }
      if (init.method === 'PUT') {
        putCalls += 1
        return jsonResponse({ ok: true, id: `task-${putCalls}`, type: 'sync_package', state: 'waiting' }, 201)
      }
      if (url.includes('/syncs/task-1')) {
        return jsonResponse({
          ok: true,
          id: 'task-1',
          type: 'sync_package',
          state: 'success',
          logUrl: 'https://registry.npmmirror.com/-/package/@yakit-libs/yakit-ui-icons/syncs/task-1/log',
        })
      }
      mirrorGetCalls += 1
      if (mirrorGetCalls === 1) {
        return jsonResponse({ error: `[NOT_FOUND] ${ICONS}@${VERSION} not found` }, 404)
      }
      return jsonResponse({ name: ICONS, version: VERSION, dist: { integrity: INTEGRITY } })
    },
  })

  assert.equal(res.ok, true)
  assert.equal(res.status, 'synced')
  assert.equal(res.probes, 2)
  assert.equal(res.retriggered, true)
  assert.equal(res.taskId, 'task-2')
  assert.equal(putCalls, 2)
  assert.deepEqual(sleeps, [5000, 5000])
})

test('stops immediately on integrity mismatch and respects non-blocking vs strict exit code', async () => {
  const warnings = []
  const summaries = []
  const fetcher = async (url, init) => {
    if (url.startsWith('https://registry.npmjs.org/')) return jsonResponse({ name: ICONS, version: VERSION })
    if (init.method === 'PUT') return jsonResponse({ ok: true, id: 'task-9', state: 'waiting' }, 201)
    if (url.includes('/log')) return textResponse('line1\nline2\n')
    return jsonResponse({ name: ICONS, version: VERSION, dist: { integrity: 'sha512-WRONG' } })
  }

  const nonStrict = await main(
    { package: `${ICONS}@${VERSION}` },
    {
      cwd: tmpdir(),
      fetcher,
      sleep: async () => {},
      logger: createLogger(),
      warnAnnotation: (msg) => warnings.push(msg),
      writeSummary: (md) => summaries.push(md),
    },
  )
  // CLI mode without manifest has no expectedIntegrity, so pass target directly for mismatch test:
  assert.equal(nonStrict.ok, true)

  const mismatch = await syncPackageToNpmmirror(baseTarget(), {
    fetcher,
    sleep: async () => {},
    logger: createLogger(),
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.status, 'integrity-mismatch')
  assert.equal(mismatch.probes, 1)
  assert.equal(mismatch.logTail, 'line1\nline2')

  const tempDir = mkdtempSync(join(tmpdir(), 'yakit-sync-test-'))
  try {
    mkdirSync(join(tempDir, '.release/verified'), { recursive: true })
    writeFileSync(
      join(tempDir, '.release/verified/verification-manifest.json'),
      JSON.stringify({
        releases: [{ name: ICONS, version: VERSION, tarball: { integrity: INTEGRITY } }],
      }),
    )

    const ciNonStrict = await main(
      {},
      {
        cwd: tempDir,
        env: { PACKAGE_NAME: ICONS },
        fetcher,
        sleep: async () => {},
        logger: createLogger(),
        warnAnnotation: (msg) => warnings.push(msg),
        writeSummary: (md) => summaries.push(md),
      },
    )
    assert.equal(ciNonStrict.ok, false)
    assert.equal(ciNonStrict.exitCode, 0)
    assert.ok(warnings.some((w) => w.includes('integrity 不一致')))

    const ciStrict = await main(
      { strict: true },
      {
        cwd: tempDir,
        env: { PACKAGE_NAME: ICONS },
        fetcher,
        sleep: async () => {},
        logger: createLogger(),
        warnAnnotation: () => {},
        writeSummary: () => {},
      },
    )
    assert.equal(ciStrict.exitCode, 1)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('stops after 3 probes with [5000, 5000, 10000], fetches log tail and exits 0 unless strict', async () => {
  const sleeps = []
  const warnings = []
  const summaries = []
  let mirrorGetCalls = 0

  const fetcher = async (url, init) => {
    if (url.startsWith('https://registry.npmjs.org/')) return jsonResponse({ name: ICONS, version: VERSION })
    if (init.method === 'PUT') return jsonResponse({ ok: true, id: 'task-3', state: 'waiting' }, 201)
    if (url.endsWith('/syncs/task-3')) return jsonResponse({ ok: true, id: 'task-3', state: 'processing' })
    if (url.endsWith('/syncs/task-3/log')) return textResponse('start\nsyncing...\nstill waiting\n')
    mirrorGetCalls += 1
    return jsonResponse({ error: `[NOT_FOUND] ${ICONS}@${VERSION} not found` }, 404)
  }

  const res = await main(
    { package: `${ICONS}@${VERSION}` },
    {
      cwd: tmpdir(),
      fetcher,
      sleep: async (ms) => sleeps.push(ms),
      logger: createLogger(),
      warnAnnotation: (msg) => warnings.push(msg),
      writeSummary: (md) => summaries.push(md),
    },
  )

  assert.equal(mirrorGetCalls, 3)
  assert.deepEqual(sleeps, [5000, 5000, 10000])
  assert.equal(res.ok, false)
  assert.equal(res.status, 'unconfirmed')
  assert.equal(res.exitCode, 0)
  assert.equal(res.logTail, 'start\nsyncing...\nstill waiting')
  assert.match(warnings[0], /sync-npmmirror\.mjs --package @yakit-libs\/yakit-ui-icons@0\.3\.9/)
  assert.match(summaries[0], /告警（未阻断发布）/)
  assert.match(summaries[0], /查看 npmmirror 日志/)
})

test('retries PUT on 429/503 and returns non-blocking exitCode 0 when trigger keeps failing', async () => {
  let putCalls = 0
  const sleeps = []
  const res = await main(
    { package: `${ICONS}@${VERSION}` },
    {
      cwd: tmpdir(),
      sleep: async (ms) => sleeps.push(ms),
      logger: createLogger(),
      warnAnnotation: () => {},
      writeSummary: () => {},
      fetcher: async (url, init) => {
        if (url.startsWith('https://registry.npmjs.org/')) return jsonResponse({ name: ICONS, version: VERSION })
        if (init.method === 'PUT') {
          putCalls += 1
          return putCalls === 1
            ? jsonResponse({ error: 'rate limit' }, 429, { 'Retry-After': '1' })
            : jsonResponse({ error: 'unavailable' }, 503)
        }
        return assert.fail('should not poll mirror when trigger failed')
      },
    },
  )

  assert.equal(putCalls, 3)
  assert.deepEqual(sleeps, [1000, 2000])
  assert.equal(res.ok, false)
  assert.equal(res.status, 'trigger-failed')
  assert.equal(res.exitCode, 0)
})

test('parseArgv handles flags and resolves CI manifest target', () => {
  const argv = parseArgv(['--package', `${ICONS}@${VERSION}`, '--dry-run', '--strict', '--mirror=https://example.com'])
  assert.deepEqual(argv, {
    package: `${ICONS}@${VERSION}`,
    dryRun: true,
    strict: true,
    mirror: 'https://example.com',
  })

  const tempDir = mkdtempSync(join(tmpdir(), 'yakit-sync-manifest-'))
  try {
    mkdirSync(join(tempDir, '.release/verified'), { recursive: true })
    mkdirSync(join(tempDir, 'packages/yakit-ui-icons'), { recursive: true })
    writeFileSync(
      join(tempDir, '.release/verified/verification-manifest.json'),
      JSON.stringify({ releases: [{ name: ICONS, version: VERSION, tarball: { integrity: INTEGRITY } }] }),
    )
    writeFileSync(
      join(tempDir, 'packages/yakit-ui-icons/package.json'),
      JSON.stringify({
        name: ICONS,
        version: VERSION,
        private: false,
        publishConfig: { registry: 'https://registry.npmjs.org/' },
      }),
    )

    const target = resolveTarget({}, { PACKAGE_NAME: ICONS }, { cwd: tempDir })
    assert.equal(target.name, ICONS)
    assert.equal(target.version, VERSION)
    assert.equal(target.expectedIntegrity, INTEGRITY)
    assert.equal(target.isPrivate, false)
    assert.equal(target.registry, 'https://registry.npmjs.org/')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
