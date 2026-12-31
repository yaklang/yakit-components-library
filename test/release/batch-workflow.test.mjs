import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { allocate } from '../../scripts/release/batch-route.mjs'
import { ICONS, UI, recordedPRs, selectArtifact } from '../../scripts/release/batch-state.mjs'
import { addToChangelog, batchVersion, splitNote } from '../../scripts/release/manage-batch-pr.mjs'
import { confirm, outcome, resumePhase, sendOnce } from '../../scripts/release/send-batch-package.mjs'
import { attach, packageNotes } from '../../scripts/release/finish-batch-release.mjs'
import { extractWorkflowJobs } from './helpers/release-contracts.mjs'

const note = { id: 'button', summary: '修复按钮', releases: [{ name: UI, type: 'patch' }] }
const pending = (name, phase, scope = [name]) => ({
  name,
  state: { phase, run: '99', source: 'abc' },
  batch: { scope: scope.map((name) => ({ name })) },
})
test('all effective changesets on main count regardless of which merge added them', () => {
  assert.deepEqual(allocate({ notes: [note], pending: [] })[0].names, [UI])
  assert.deepEqual(allocate({ notes: [], pending: [] }), [])
  assert.deepEqual(allocate({ notes: [{ ...note, releases: [{ name: UI, type: 'none' }] }], pending: [] }), [])
})
test('pre-npm build failure keeps original version and admits a new package', () => {
  const [repair, regular] = allocate({ notes: [note], pending: [pending(ICONS, 'building')] })
  assert.deepEqual(repair.frozen, [ICONS])
  assert.deepEqual(repair.names, [ICONS, UI])
  assert.deepEqual(regular.names, [])
})
test('a manual or stale refresh can recover a consumed batch without a new note', () => {
  const stale = pending(UI, 'stale')
  const [replacement] = allocate({ notes: [], pending: [stale], refresh: true })
  assert.equal(replacement.replacement, true)
  assert.equal(replacement.run, '99')
  assert.deepEqual(replacement.names, [UI])
  assert.equal(batchVersion('0.2.9', '0.3.0', ['minor', 'patch']), '0.3.0')
  assert.equal(batchVersion('0.2.9', '0.2.10', ['minor']), '0.3.0')
  assert.equal(batchVersion('0.2.9', '0.3.0', ['major', 'minor']), '1.0.0')
  assert.equal(batchVersion('0.2.9', '1.0.0', ['major']), '1.0.0')
})

test('changes for a previously published companion stay in a separate release PR', () => {
  const stale = pending(UI, 'stale')
  stale.batch.companions = { [ICONS]: '0.3.5' }
  const iconsNote = { ...note, releases: [{ name: ICONS, type: 'minor' }] }
  const [repair, regular] = allocate({ notes: [iconsNote], pending: [stale], refresh: true })
  assert.deepEqual(repair.names, [UI])
  assert.deepEqual(regular.names, [ICONS])
})

test('partial release splits a shared changeset across repair and normal PRs', () => {
  const shared = { ...note, releases: [...note.releases, { name: ICONS, type: 'minor' }] }
  const [repair, regular] = allocate({
    notes: [shared],
    pending: [pending(UI, 'rejected', [ICONS, UI])],
  })
  assert.deepEqual(repair.names, [UI])
  assert.deepEqual(regular.names, [ICONS])
  assert.deepEqual(splitNote(shared, repair).remaining, [shared.releases[1]])
  assert.deepEqual(splitNote(shared, regular).remaining, [shared.releases[0]])
  const changelog = addToChangelog('## 0.3.0\n\noriginal\n\n## 0.2.9\n', '0.3.0', [note.summary])
  assert.match(changelog, /## 0\.3\.0[\s\S]*修复按钮[\s\S]*## 0\.2\.9/)
})
test('uncertain send cannot be folded into a different tarball', () => {
  assert.throws(() => allocate({ notes: [note], pending: [pending(UI, 'sending')] }), /核对/)
})
test('exit zero succeeds even before npm metadata is visible; timeouts and conflicts require reconciliation', async () => {
  assert.equal(outcome({ status: 0 }), 'published')
  for (const stderr of [
    'npm error code ECONNRESET',
    'npm error code ETIMEDOUT',
    'npm error code E408',
    'npm error code E409',
    'npm error code E503',
    'npm error code E422\nnpm error version already exists',
    'npm error code E403\ncannot publish over previously published version',
  ])
    assert.equal(outcome({ status: 1, stderr }), 'sending')
  for (const code of ['E401', 'E400', 'E422', 'EPRIVATE', 'EBADSEMVER', 'EINVALIDPACKAGENAME', 'EJSONPARSE'])
    assert.equal(outcome({ status: 1, stderr: 'npm error code ' + code }), 'rejected', code)
  assert.equal(
    outcome({ status: 1, stderr: 'npm ERR! code ECONNREFUSED\nPUT https://registry.npmjs.org/pkg' }),
    'rejected',
  )
  assert.equal(outcome({ status: 1, stderr: 'npm error code ECONNREFUSED' }), 'sending')
  assert.equal(outcome({ status: null, signal: 'SIGTERM', stderr: 'npm error code E422' }), 'sending')
  const entry = { name: UI, version: '0.3.0', tarball: { integrity: 'sha512-abc' } }
  await assert.rejects(
    confirm(entry, { fetcher: async () => new Response(null, { status: 404 }), attempts: 1 }),
    /未知/,
  )
  await assert.rejects(
    confirm(entry, { fetcher: async () => Response.json({ ...entry, dist: { integrity: 'other' } }), attempts: 1 }),
    /不一致/,
  )
  await confirm(entry, { fetcher: async () => Response.json({ ...entry, dist: entry.tarball }), attempts: 1 })
})
test('artifact selection checks run, expiry and ambiguity', () => {
  const artifact = { id: 1, name: 'yakit-ui-verification-99-1', digest: 'sha256:' + 'a'.repeat(64) }
  assert.equal(selectArtifact([artifact], '99').id, 1)
  assert.throws(() => selectArtifact([artifact, { ...artifact, id: 2 }], '99'), /多个/)
  assert.throws(() => selectArtifact([{ ...artifact, expired: true }], '99', '1'), /过期/)
  assert.throws(() => selectArtifact([artifact], '98', '1'), /未生成/)
})
test('release body shows only the package PR list', () => {
  const pr = { number: 77, title: 'Icons fix' }
  assert.equal(packageNotes([pr]), '- #77 Icons fix')
})
test('UI 0.3.0 reconciliation excludes the historical icon PRs only for that release', () => {
  const sha = 'eb1350d325a7f5a011d411312c03b356cfce7a50'
  const detail = { prs: [32, 38, 45, 46, 54, 60, 71, 76, 84].map((number) => ({ number })) }
  assert.deepEqual(
    recordedPRs(sha, UI, detail).map((pr) => pr.number),
    [46, 60, 76, 84],
  )
  assert.deepEqual(recordedPRs(sha, ICONS, detail), detail.prs)
  assert.deepEqual(recordedPRs('another-release', UI, detail), detail.prs)
})
test('only the two ordered send jobs receive npm authority and both require verified files', () => {
  const wf = readFileSync(new URL('../../.github/workflows/publish.yml', import.meta.url), 'utf8')
  const jobs = extractWorkflowJobs(wf)
  assert.deepEqual(
    [...jobs.keys()],
    [
      'route',
      'manage-pr',
      'prepare-release',
      'build-and-test',
      'verify-artifacts',
      'publish-icons',
      'publish-ui',
      'release-icons',
      'release-ui',
      'summary',
    ],
  )
  assert.doesNotMatch(wf, /pull_request_target:|head\.sha|post-publish-smoke|wait-for-publication/m)
  assert.match(jobs.get('route'), /github\.event_name == 'push'/)
  for (const [key, body] of jobs) {
    assert.equal(/id-token: write/.test(body), key.startsWith('publish-'))
    if (key.startsWith('publish-')) {
      for (const pattern of [
        /environment: npm-release/,
        /NPM_TRUSTED_PUBLISHING_ENABLED/,
        /needs.verify-artifacts.result == 'success'/,
        /download-batch.mjs/,
        /contents: read/,
      ])
        assert.match(body, pattern)
      assert.doesNotMatch(body, /contents: write|pnpm install|run build/)
    }
  }
  assert.match(jobs.get('publish-ui'), /needs.publish-icons.result == 'success'/)
  assert.doesNotMatch(jobs.get('release-icons'), /needs.publish-ui/)
  assert.doesNotMatch(jobs.get('publish-icons'), /sync-npmmirror/)
  assert.doesNotMatch(jobs.get('publish-ui'), /sync-npmmirror/)
  for (const [releaseJob, publishJob] of [
    ['release-icons', 'publish-icons'],
    ['release-ui', 'publish-ui'],
  ]) {
    const body = jobs.get(releaseJob)
    assert.match(body, /id: download/)
    assert.match(body, /name: Sync npmmirror/)
    assert.match(body, new RegExp(`needs\\.${publishJob}\\.result == 'success'`))
    assert.match(body, /continue-on-error: true/)
    assert.match(body, /timeout-minutes: 3/)
    assert.match(body, /GH_TOKEN: ''/)
    assert.match(body, /GITHUB_TOKEN: ''/)
    assert.match(body, /run: node scripts\/release\/sync-npmmirror\.mjs/)
  }
  assert.match(jobs.get('summary'), /always\(\)/)
})

test('only the proven pre-publish rejection of UI 0.3.0 can retry an interrupted sending status', async () => {
  const entry = { identity: UI + '@0.3.0' }
  const state = {
    phase: 'sending',
    statusId: 60827286892,
    run: '47756930493',
    artifact: '16032419494',
    source: 'eb1350d325a7f5a011d411312c03b356cfce7a50',
  }
  const probe = (status) => async () => new Response(null, { status })
  assert.equal(await resumePhase(entry, state, 'workflow_dispatch', probe(404)), 'rejected')
  assert.equal(await resumePhase(entry, state, 'workflow_dispatch', probe(200)), 'sending')
  await assert.rejects(resumePhase(entry, state, 'workflow_dispatch', probe(503)), /503/)
  for (const change of [{ statusId: 60827286893 }, { run: '1' }, { artifact: '2' }, { source: 'other' }]) {
    assert.equal(await resumePhase(entry, { ...state, ...change }, 'workflow_dispatch', assert.fail), 'sending')
  }
  assert.equal(await resumePhase(entry, state, 'push', assert.fail), 'sending')
})

test('a durable send survives network interruption without a second publish request', async () => {
  let phase = 'building',
    calls = 0,
    queries = 0
  const entry = { identity: 'icons@0.3.4' }
  const services = {
    persist: (next) => {
      phase = next
    },
    publish: () => {
      calls++
      return { status: null, signal: 'SIGTERM' }
    },
    reconcile: async () => {
      queries++
      throw Error('unknown')
    },
  }
  await assert.rejects(sendOnce(entry, phase, services), /unknown/)
  assert.equal(phase, 'sending')
  await sendOnce(entry, phase, {
    ...services,
    reconcile: async () => {
      queries++
    },
  })
  await sendOnce(entry, phase, services)
  assert.deepEqual([phase, calls, queries], ['published', 1, 2])
})
test('exit zero reaches metadata without polling and a rejected sibling can retry independently', async () => {
  const states = {},
    events = []
  const send = (name, status) =>
    sendOnce({ identity: name }, states[name] || 'building', {
      persist: (phase) => {
        states[name] = phase
        events.push(name + ' ' + phase)
      },
      publish: () => {
        events.push(name + ' npm')
        return {
          status,
          stderr: status
            ? 'npm error code E422\nnpm error 422 Unprocessable Entity - PUT https://registry.npmjs.org/pkg'
            : '',
        }
      },
      reconcile: () => assert.fail('unexpected registry query'),
    })
  await send('icons', 0)
  await assert.rejects(send('ui', 1), /明确拒绝/)
  assert.equal(states.ui, 'rejected')
  await send('icons', 0)
  await send('ui', 0)
  assert.deepEqual(
    events.filter((x) => x.endsWith(' npm')),
    ['icons npm', 'ui npm', 'ui npm'],
  )
  assert.deepEqual(states, { icons: 'published', ui: 'published' })
})
test('both release Assets converge on the repaired ZIP and an old rerun cannot overwrite it', async () => {
  const old = 'a'.repeat(40),
    fixed = 'b'.repeat(40),
    filename = 'storybook-ui-0.3.0-icons-0.3.5.zip'
  const releases = new Map([
    ['icons', []],
    ['ui', []],
  ])
  const service = {
    get: (tag) => releases.get(tag),
    upload: (tag, digest, source) =>
      releases.set(tag, [{ name: filename, digest: 'sha256:' + digest, label: 'yakit-docs:' + source }]),
    remove: () => assert.fail('unrelated asset was touched'),
    ancestor: (a, b) => a === old && b === fixed,
  }
  const upload = (tag, source, digest) => attach(tag, digest, { filename, sha256: digest }, source, service)
  await upload('icons', old, 'original')
  await upload('ui', fixed, 'final')
  await upload('icons', fixed, 'final')
  await upload('icons', old, 'original')
  assert.deepEqual(releases.get('icons'), releases.get('ui'))
  assert.equal(releases.get('ui')[0].digest, 'sha256:final')
})
