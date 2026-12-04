import { api, env, selectArtifact } from './batch-state.mjs'
import { downloadPublicationArtifacts } from './download-publication-artifacts.mjs'

// Bind the bytes that are extracted to GitHub's archive digest, even during cross-run recovery.
const artifact = api('actions/artifacts/' + env.ARTIFACT)
selectArtifact([artifact], env.SOURCE_RUN, env.ARTIFACT)
if (String(artifact.workflow_run?.id) !== env.SOURCE_RUN) throw Error('验证产物与原运行 ID 不符')
await downloadPublicationArtifacts({
  inventory: {
    schemaId: 'yakit-ui-publication-artifact-inventory/v1',
    repository: env.GITHUB_REPOSITORY,
    artifacts: [{ id: artifact.id, name: 'verified', digest: artifact.digest }],
  },
  outputRoot: '.release',
  repository: env.GITHUB_REPOSITORY,
  token: env.GITHUB_TOKEN,
})
