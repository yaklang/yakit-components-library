#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { createVerificationManifest, sha256File, validateVerificationManifest } from './verification-manifest.mjs'
import { createPublicationOutbox } from './publication-consumer.mjs'
import { readIconsBaseline, resolveCompatibilityBaseline } from './compatibility-baseline.mjs'
import { impactProbesForRelease } from './release-impact.mjs'
import { stableVersion } from './stable-version.mjs'
import { ICONS, UI } from './storybook-release.mjs'
import { verifyPackDirectory } from './verify-pack-directory.mjs'

const root = path.resolve(import.meta.dirname, '../..')

function requiredEnvironment(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function readArtifactMetadata(repository, artifactId, token) {
  const response = await fetch(
    `https://api.github.com/repos/${repository}/actions/artifacts/${encodeURIComponent(artifactId)}`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    },
  )
  if (!response.ok) throw new Error(`GitHub artifact lookup failed with HTTP ${response.status}`)
  const artifact = await response.json()
  if (String(artifact.id) !== String(artifactId)) throw new Error('GitHub artifact ID mismatch')
  if (artifact.expired) throw new Error('Changesets pack artifact has expired')
  if (!/^sha256:[0-9a-f]{64}$/i.test(artifact.digest ?? '')) {
    throw new Error('Changesets pack artifact has no valid GitHub digest')
  }
  return artifact
}

const packDirectory = path.resolve(requiredEnvironment('PACK_DIRECTORY'))
const packArtifactId = requiredEnvironment('PACK_ARTIFACT_ID')
const repository = requiredEnvironment('GITHUB_REPOSITORY')
const workflowCommitSha = process.env.RELEASE_SOURCE_SHA || requiredEnvironment('GITHUB_SHA')
const runId = requiredEnvironment('GITHUB_RUN_ID')
const runAttempt = requiredEnvironment('GITHUB_RUN_ATTEMPT')
const sourceRef = requiredEnvironment('GITHUB_REF')
if (sourceRef !== 'refs/heads/main') throw new Error(`unsupported release ref: ${sourceRef}`)
const githubToken = requiredEnvironment('GITHUB_TOKEN')

const packDirectoryResult = await verifyPackDirectory({
  directory: packDirectory,
})
const impactOutputPath = path.resolve(requiredEnvironment('RELEASE_IMPACT_OUTPUT'))
const releaseSet = packDirectoryResult.packages.map((item) => item.package)
const compatibilityBaselineDownloads = []
if (releaseSet.length === 1) {
  const baseline =
    releaseSet[0] === UI
      ? await readIconsBaseline(path.dirname(impactOutputPath))
      : await resolveCompatibilityBaseline(UI, 'latest')
  compatibilityBaselineDownloads.push(baseline)
}
for (const item of packDirectoryResult.packages) {
  const packageManifest = JSON.parse(
    execFileSync('tar', ['-xOzf', item.tarball, 'package/package.json'], { encoding: 'utf8' }),
  )
  if (packageManifest.name !== item.package || packageManifest.private === true)
    throw new Error(`Changesets artifact contains an invalid public package ${item.package}`)
  if (item.package === UI) {
    const iconsVersion =
      compatibilityBaselineDownloads[0]?.identity.version ??
      JSON.parse(await readFile(path.join(root, 'packages/yakit-ui-icons/package.json'), 'utf8')).version
    if (packageManifest.dependencies?.[ICONS] !== iconsVersion)
      throw new Error(`UI tarball must depend on ${ICONS}@${iconsVersion}`)
  }
  if (!stableVersion.test(packageManifest.version))
    throw new Error(`Changesets artifact requires a stable version for ${item.package}`)
}

const artifact = await readArtifactMetadata(repository, packArtifactId, githubToken)
if (artifact.workflow_run?.id && String(artifact.workflow_run.id) !== runId) {
  throw new Error('Changesets pack artifact belongs to a different workflow run')
}
const impactResult = JSON.parse(await readFile(impactOutputPath, 'utf8'))
const impactProbeSet = impactProbesForRelease(impactResult, releaseSet)
const compatibilityBaselineSet = compatibilityBaselineDownloads.map((item) => item.identity)
const manifest = await createVerificationManifest({
  repository,
  workflowCommitSha,
  runId,
  runAttempt,
  sourceRef,
  packArtifactId,
  packArtifactDigest: artifact.digest,
  releaseSet,
  impactProbeSet,
  deferredImpact: impactResult.deferredImpact,
  compatibilityBaselineSet,
  artifacts: packDirectoryResult.packages.map((item) => ({
    package: item.package,
    version: item.version,
    tarballPath: item.tarball,
    distTag: 'latest',
    unpackedBytes: item.unpackedBytes,
    fileCount: item.fileCount,
  })),
  gates: {
    build: 'passed',
    packagePolicy: 'passed',
  },
})
const outputDirectory = path.join(root, '.release/verified')
await mkdir(outputDirectory, { recursive: true })
for (const item of packDirectoryResult.packages) {
  await copyFile(item.tarball, path.join(outputDirectory, path.basename(item.tarball)), constants.COPYFILE_EXCL)
}
for (const baseline of compatibilityBaselineDownloads) {
  await writeFile(path.join(outputDirectory, baseline.identity.filename), baseline.bytes, { flag: 'wx' })
}
const outboxPath = path.join(outputDirectory, 'transactional-outbox.json')
await writeFile(outboxPath, `${JSON.stringify(createPublicationOutbox(manifest), null, 2)}\n`, { flag: 'wx' })
manifest.publicationOutbox = {
  filename: path.basename(outboxPath),
  sha256: await sha256File(outboxPath),
}
await validateVerificationManifest(manifest, {
  allowDraft: true,
  evidenceDirectory: outputDirectory,
  repository,
  workflowCommitSha,
  runId,
  sourceRef,
  packArtifactId,
  expectedPackages: manifest.releaseSet,
  tarballPaths: Object.fromEntries(
    packDirectoryResult.packages.map((item) => [item.package, path.join(outputDirectory, path.basename(item.tarball))]),
  ),
})
await writeFile(path.join(outputDirectory, 'verification-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
  flag: 'wx',
})

console.log(
  JSON.stringify(
    {
      artifactId: packArtifactId,
      releaseSet: manifest.releaseSet,
      packages: manifest.releases.map((item) => item.identity),
    },
    null,
    2,
  ),
)
