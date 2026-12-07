import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

import {
  assertCredentialFree,
  extractWorkflowJobs,
  isFullShaActionReference,
  thirdPartyActionReferences,
} from './helpers/release-contracts.mjs'

const root = resolve(import.meta.dirname, '../..')
const workflow = (name) => {
  const file = join(root, '.github/workflows', name)
  assert.ok(existsSync(file), `${name} must exist`)
  return readFileSync(file, 'utf8')
}

test('CI workflow has no publish credential or OIDC authority', () => {
  const source = workflow('ci.yml')
  assertCredentialFree('ci.yml', source)
  assert.doesNotMatch(source, /id-token:\s*write/)
  assert.doesNotMatch(source, /npm\s+publish|changesets\/action\/publish|pull_request_target/)
})

test('CI consumers reuse icon builds and publish verification gates auto-import', () => {
  const jobs = extractWorkflowJobs(workflow('ci.yml'))
  const icons = jobs.get('icons') ?? ''
  const ui = jobs.get('ui') ?? ''
  assert.match(icons, /run: pnpm --filter @yakit-libs\/yakit-ui-icons run build/)
  assert.match(ui, /needs: \[scope, icons\]/)
  assert.match(ui, /name: icons-dist/)
  assert.match(ui, /run: pnpm run test:auto-import/)
  assert.match(ui, /run: pnpm --filter @yakit-libs\/yakit-ui run build:package:prepared/)
  const publish = extractWorkflowJobs(workflow('publish.yml')).get('build-and-test') ?? ''
  const autoImport = publish.indexOf('run: pnpm run test:auto-import')
  for (const command of [
    'run: pnpm --filter @yakit-libs/yakit-ui-icons run build',
    'run: pnpm --filter @yakit-libs/yakit-ui run build:package:prepared',
  ])
    assert.ok(publish.indexOf(command) >= 0 && publish.indexOf(command) < autoImport)
})

test('publish runs package checks only for members of the verified release set', () => {
  const build = extractWorkflowJobs(workflow('publish.yml')).get('build-and-test')
  const steps = build.split(/^      - name: /m)
  assert.match(build, /id: scope\n\s+run: pnpm run release:deferral-check --publish-plan/)
  for (const [name, commands] of [
    [
      '@yakit-libs/yakit-ui-icons',
      ['run build', 'run lint', 'pnpm icons:check', 'run verify:package', '--dir storybook run test:icons'],
    ],
    [
      '@yakit-libs/yakit-ui',
      ['run lint', 'run test:types', 'run test:ci', 'run test:release', 'run build:package:prepared'],
    ],
  ]) {
    for (const command of commands) {
      const needle = command.startsWith('run ') ? `--filter ${name} ${command}` : command
      const matches = steps.filter((step) => step.includes(needle))
      assert.equal(matches.length, 1, needle)
      assert.ok(matches[0].includes(`if: contains(fromJSON(steps.scope.outputs.packages), '${name}')`), needle)
    }
  }
  assert.match(build, /AUTO_IMPORT_RELEASE_PACKAGES: \$\{\{ steps\.scope\.outputs\.packages \}\}/)
  const pin = steps.find((step) =>
    step.includes('run: node scripts/release/compatibility-baseline.mjs .release/impact'),
  )
  assert.ok(pin?.includes("!contains(fromJSON(steps.scope.outputs.packages), '@yakit-libs/yakit-ui-icons')"))
  assert.ok(build.indexOf(pin) < build.indexOf('run: pnpm --filter @yakit-libs/yakit-ui run build:package:prepared'))
})

test('all third-party workflow actions are pinned to full commit SHAs', () => {
  for (const name of ['ci.yml', 'publish.yml']) {
    const references = thirdPartyActionReferences(workflow(name))
    assert.ok(references.length > 0, `${name} must use reviewed actions`)
    assert.deepEqual(
      references.filter((reference) => !isFullShaActionReference(reference)),
      [],
      `${name} contains mutable action references`,
    )
  }
})

test('release actions use the reviewed upstream commit SHAs', () => {
  const reviewed = new Map([
    ['actions/checkout', '3d3c42e5aac5ba805825da76410c181273ba90b1'],
    ['actions/setup-node', '820762786026740c76f36085b0efc47a31fe5020'],
    ['actions/upload-artifact', '330a01c490aca151604b8cf639adc76d48f6c5d4'],
    ['actions/download-artifact', '018cc2cf5baa6db3ef3c5f8a56943fffe632ef53'],
    ['pnpm/action-setup', 'fc06bc1257f339d1d5d8b3a19a8cae5388b55320'],
    // v2.1.1 is annotated: pin the peeled commit, not the tag-object SHA.
    ['changesets/action/select-mode', '8488615a623b1b9c987934bb89eae8af6a946ac1'],
    ['changesets/action/version', '8488615a623b1b9c987934bb89eae8af6a946ac1'],
    ['changesets/action/pack', '8488615a623b1b9c987934bb89eae8af6a946ac1'],
  ])
  const references = ['ci.yml', 'publish.yml'].flatMap((name) => thirdPartyActionReferences(workflow(name)))
  for (const reference of references) {
    const split = reference.lastIndexOf('@')
    const action = reference.slice(0, split)
    const sha = reference.slice(split + 1)
    assert.equal(sha, reviewed.get(action), `${action} must use its reviewed SHA`)
  }
})

test('publish workflow defaults to no workflow-level authority', () => {
  const source = workflow('publish.yml')
  assert.match(source, /^permissions:\s*\{\}\s*$/m)
  assert.doesNotMatch(source, /actions:\s*write/)
  assertCredentialFree('publish.yml', source)
})

test('normal and recovery publication share one global lock', () => {
  const source = workflow('publish.yml')
  assert.match(source, /concurrency:\s*\n\s*group:\s*yakit-ui-npm-release\s*\n\s*cancel-in-progress:\s*false/)
  assert.doesNotMatch(source, /group:[^\n]*(?:github\.ref|github\.workflow)/)
})

test('manual dispatch reaches the branch check before checkout and reports an invalid ref', () => {
  const jobs = extractWorkflowJobs(workflow('publish.yml'))
  const route = jobs.get('route')
  assert.match(
    route,
    /^    if: github\.event_name == 'workflow_dispatch' \|\| \(github\.event_name == 'push' && !github\.event\.deleted\)$/m,
  )
  const beforeCheckout = route.split('uses: actions/checkout@')[0]
  assert.match(beforeCheckout, /id: manual_ref\n\s+if: github\.event_name == 'workflow_dispatch'/)
  assert.match(beforeCheckout, /"\$GITHUB_REF" != refs\/heads\/main/)
  assert.match(beforeCheckout, /::error::[\s\S]*GITHUB_STEP_SUMMARY[\s\S]*exit 1/)
  assert.match(route, /manual_ref_check: \$\{\{ steps\.manual_ref\.outcome \}\}/)
  assert.match(jobs.get('summary'), /needs\.route\.outputs\.manual_ref_check == 'success'/)
})

test('verification artifacts are retained for the recovery window', () => {
  const source = workflow('publish.yml')
  const retentions = [...source.matchAll(/retention-days:\s*(\d+)/g)].map((match) => Number(match[1]))
  assert.ok(retentions.length > 0, 'at least one release artifact must declare retention')
  assert.ok(retentions.every((days) => days >= 30))
})

test('workflow release script references exist in the repository', () => {
  for (const name of ['ci.yml', 'publish.yml']) {
    const source = workflow(name)
    const scripts = [...source.matchAll(/\bnode\s+(scripts\/release\/[A-Za-z0-9._/-]+\.mjs)\b/g)].map(
      (match) => match[1],
    )
    for (const script of scripts) {
      assert.ok(existsSync(join(root, script)), `${name} references missing ${script}`)
    }
  }
})
