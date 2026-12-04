import { appendFileSync, existsSync } from 'node:fs'
import { api, env, record, read, runLink, scopeFile } from './batch-state.mjs'

const jobs = JSON.parse(env.JOBS)
const run = env.SOURCE_RUN
const link = runLink(run)
const failed = Object.entries(jobs)
  .filter(([, j]) => ['failure', 'cancelled'].includes(j.result))
  .map(([k]) => k)
const mode = jobs.route.outputs.mode
const scope = jobs['prepare-release'].outputs.scope
const packages = scope ? JSON.parse(scope) : mode === 'build' && existsSync(scopeFile) ? read(scopeFile) : []
const rows = [
  '## 发布结果',
  '',
  '原运行 [' + run + '](' + link + ') · 本次运行 ' + env.GITHUB_RUN_ID + ' · 第 ' + env.GITHUB_RUN_ATTEMPT + ' 次尝试',
  '',
  'source_run_id = ' + run,
  '工具提交：' + env.RELEASE_SOURCE_SHA,
  '产物源码提交：' + (jobs['prepare-release'].outputs.source || '未确定'),
  '',
  '处理路径：' + (mode || '分流未完成'),
  '',
  '包版本：' + (packages.map((p) => p.name + '@' + p.version).join('、') || '未确定'),
  '',
  '失败阶段：' + (failed.join('、') || '无'),
]
if (mode === 'stale') {
  rows.push('', '合并的发布计划已过期，本次跳过发包。请在 manage-pr 的摘要中查看替代 PR。')
  if (failed.includes('manage-pr')) rows.push('补建时选择 Run workflow → 创建或更新发布 PR，填写本次运行 ID。')
}
if (['build', 'restore'].includes(mode) || failed.length) {
  try {
    const inventory = api('actions/runs/' + run + '/artifacts?per_page=100', null, { pages: true }).flatMap(
      (x) => x.artifacts,
    )
    const artifacts = inventory.filter((a) =>
      new RegExp('^yakit-ui-verification-' + run + '(?:-[0-9]+)?$').test(a.name),
    )
    rows.push(
      '',
      ...artifacts.map(
        (a) =>
          '- [' +
          a.name +
          '](' +
          link +
          '/artifacts/' +
          a.id +
          ') · verification_artifact_id = ' +
          a.id +
          (a.expired ? '（已过期）' : ''),
      ),
    )
    if (!artifacts.length)
      rows.push(
        jobs['verify-artifacts'].result === 'success' || mode === 'restore'
          ? '未找到验证产物，检查是否已删除。'
          : '未生成验证产物，无需填写产物 ID。',
      )
  } catch (error) {
    rows.push('无法核实产物状态：' + error.message)
  }
}
if (failed.length) {
  rows.push('', '### 下一步')
  if (failed.includes('build-and-test') || failed.includes('verify-artifacts'))
    rows.push('整批尚未发 npm。临时故障可重跑失败 job；需要改代码时，合入修复 PR 后审核 CI 创建的恢复 PR。')
  if (failed.some((job) => job.startsWith('release-')))
    rows.push('GitHub 收尾失败。可重跑失败 job，或在 main 手动恢复原运行，补齐 tag、Release 和 ZIP。')
  if (failed.some((job) => job.startsWith('publish-'))) {
    rows.push('网络故障可点 Re-run failed jobs。仅修复发送工具后，可点 Run workflow，选择 main 并填写上方原运行 ID。')
    const source = jobs['prepare-release'].outputs.source
    for (const p of packages) {
      try {
        const state = record(source, p.name, p.version)
        const meaning = {
          building: '已登记，尚无发送记录',
          rejected: 'npm 明确拒绝，可重试原产物',
          sending: '发送结果未知，重试时先核对原产物；仍未知时由维护者核实',
          published: 'npm 已成功',
        }
        if (state)
          rows.push(
            '- ' +
              p.name +
              '@' +
              p.version +
              ' · ' +
              meaning[state.phase] +
              ' · [运行 ' +
              state.run +
              '](' +
              runLink(state.run) +
              ')',
          )
      } catch (error) {
        rows.push('无法核实 ' + p.name + ' 的发布状态：' + error.message)
      }
    }
  }
  if (!failed.some((job) => /^(?:build-and-test|verify-artifacts|release-|publish-)/.test(job)))
    rows.push('打开失败阶段查看原因。发布范围或前序 tag 有问题时，先核对日志中列出的原版本与运行。')
}
for (const name of ['icons', 'ui'])
  rows.push(
    '',
    name +
      ' · npm ' +
      (jobs['prepare-release'].outputs['done-' + name] === 'true' ? '此前已成功' : jobs['publish-' + name].result) +
      ' · GitHub Release ' +
      jobs['release-' + name].result,
  )
appendFileSync(env.GITHUB_STEP_SUMMARY, rows.join('\n') + '\n')
