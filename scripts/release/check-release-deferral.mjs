#!/usr/bin/env node

import { appendFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import { assertRecordedReleaseScope, pendingReleaseScope, scopeFile } from './changeset-release-scope.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))

export async function checkReleaseDeferral({ directory = root, publishPlan } = {}) {
  if (publishPlan !== undefined) {
    if (publishPlan?.version !== 1 || !Array.isArray(publishPlan.plan))
      throw new Error('unsupported Changesets publish plan')
    const releases = publishPlan.plan.flat().filter((r) => r.kind === 'publish')
    assertRecordedReleaseScope(await readJson(path.join(directory, scopeFile)), releases)
    return { phase: 'publish', releases }
  }
  const files = await readdir(path.join(directory, '.changeset'))
  if (files.some((file) => file.endsWith('.md') && file !== 'README.md')) {
    return { phase: 'version', releases: await pendingReleaseScope(directory) }
  }
  return { phase: 'no-deferral' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2)
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--publish-plan'))
    throw new Error('Usage: check-release-deferral.mjs [--publish-plan <file>]')
  const publishPlan = args.length ? await readJson(path.resolve(args[1])) : undefined
  const result = await checkReleaseDeferral({ publishPlan })
  if (publishPlan && process.env.GITHUB_OUTPUT) {
    const packages = result.releases.map(({ name }) => name)
    await appendFile(process.env.GITHUB_OUTPUT, `packages=${JSON.stringify(packages)}\n`)
  }
  console.log(JSON.stringify(result, null, 2))
}
