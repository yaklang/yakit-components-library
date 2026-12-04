#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '../..')
const configPath = path.join(root, '.changeset/config.json')
const preStatePath = path.join(root, '.changeset/pre.json')
const config = JSON.parse(await readFile(configPath, 'utf8'))

function currentBranch() {
  if (process.env.GITHUB_REF_NAME) return process.env.GITHUB_REF_NAME
  return execFileSync('git', ['branch', '--show-current'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
}

const branch = currentBranch()
const failures = []

if (branch === 'main') {
  if (config.baseBranch !== 'main') failures.push(`main requires changesets baseBranch=main, got ${config.baseBranch}`)
  try {
    await stat(preStatePath)
    failures.push('main must not contain .changeset/pre.json')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
} else if (process.argv.includes('--allow-feature')) {
  console.log(JSON.stringify({ branch, mode: 'feature-no-publish' }, null, 2))
  process.exit(0)
} else {
  failures.push(`release workflow only accepts main, got ${branch}`)
}

if (failures.length > 0) {
  console.error('Release state validation failed:')
  for (const failure of failures) console.error(`- ${failure}`)
  process.exit(1)
}

console.log(JSON.stringify({ branch, mode: 'stable', tag: 'latest' }, null, 2))
