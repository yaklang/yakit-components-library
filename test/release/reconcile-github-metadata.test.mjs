import assert from 'node:assert/strict'
import test from 'node:test'

test('a rerun adds missing PRs to the existing release body and skips an unchanged body', async (t) => {
  const name = '@yakit-libs/yakit-ui'
  const version = '0.3.0'
  const tag = name + '@' + version
  const commit = 'a'.repeat(40)
  const repository = 'fixture/components'
  const notes = 'UI changes\n\n### 相关 PR\n\n- #42 Button'
  const previousEnv = process.env
  process.env = {
    ...previousEnv,
    RELEASE_REPOSITORY: repository,
    RELEASE_TAG: tag,
    RELEASE_COMMIT: commit,
    PACKAGE_NAME: name,
    PACKAGE_VERSION: version,
    GITHUB_TOKEN: 'fixture',
    RELEASE_NOTES: notes,
  }
  t.after(() => {
    process.env = previousEnv
  })

  const release = { id: 17, tag_name: tag, body: 'UI changes' }
  const updates = []
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const base = 'https://api.github.com/repos/' + repository
    if (method === 'GET' && url === base + '/git/ref/tags/' + encodeURIComponent(tag))
      return Response.json({ object: { type: 'commit', sha: commit } })
    if (method === 'GET' && url === base + '/releases/tags/' + encodeURIComponent(tag)) return Response.json(release)
    assert.equal(method, 'PATCH')
    assert.equal(url, base + '/releases/17')
    updates.push(JSON.parse(body))
    Object.assign(release, JSON.parse(body))
    return Response.json(release)
  })

  // Each import runs a fresh invocation of the CLI against the same release.
  await import('../../scripts/release/reconcile-github-metadata.mjs?retry')
  assert.deepEqual(updates, [{ body: notes }])
  await import('../../scripts/release/reconcile-github-metadata.mjs?unchanged')
  delete process.env.RELEASE_NOTES
  await import('../../scripts/release/reconcile-github-metadata.mjs?no-notes')
  assert.equal(updates.length, 1)
  process.env.RELEASE_NOTES = ''
  await import('../../scripts/release/reconcile-github-metadata.mjs?empty-list')
  assert.deepEqual(updates.at(-1), { body: '' })
})
