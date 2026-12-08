import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { versionPackages } from './changeset-release-scope.mjs'
import { stableVersion } from './stable-version.mjs'
import { ordinary, pendingNotes } from './batch-route.mjs'
import {
  api,
  changesetSource,
  recordedPRs,
  sourcePRs,
  managedBranch,
  directory,
  env,
  git,
  manifestAt,
  planFile,
  read,
  runLink,
  scopeFile,
} from './batch-state.mjs'

function renderNote(note, releases) {
  return (
    '---\n' + releases.map((r) => JSON.stringify(r.name) + ': ' + r.type).join('\n') + '\n---\n\n' + note.summary + '\n'
  )
}
export function splitNote(note, work) {
  const selected = note.releases.filter((r) => work.names.includes(r.name))
  return {
    bump: selected.filter((r) => !work.frozen.includes(r.name)),
    frozen: selected.filter((r) => work.frozen.includes(r.name) && r.type !== 'none'),
    remaining: note.releases.filter((r) => !work.names.includes(r.name)),
  }
}
export function addToChangelog(text, version, entries) {
  const heading = '## ' + version
  if (!text.split('\n').includes(heading)) throw Error('Missing changelog heading ' + heading)
  return text
    .split('\n')
    .flatMap((line) => (line === heading ? [line, '', '### 修复与补充', '', ...entries.map((s) => '- ' + s)] : [line]))
    .join('\n')
}
// Changesets already applied the original bump on main. Apply only a stronger
// level, always relative to the version before this batch first started.
export function batchVersion(previous, planned, types) {
  if (!stableVersion.test(previous) || !stableVersion.test(planned)) throw Error('批次版本必须是正式版本')
  const [major, minor, patch] = previous.split('.').map(BigInt)
  const targets = [`${major}.${minor}.${patch + 1n}`, `${major}.${minor + 1n}.0`, `${major + 1n}.0.0`]
  const original = targets.indexOf(planned)
  if (original < 0) throw Error('原批次目标不是从 ' + previous + ' 升级一次得到的版本：' + planned)
  const levels = ['patch', 'minor', 'major']
  return targets[Math.max(original, ...types.map((type) => levels.indexOf(type)))]
}

function changelogSection(name, version) {
  const source = readFileSync(directory(name) + '/CHANGELOG.md', 'utf8')
  return (
    source
      .split(/^## /m)
      .find((s) => s.startsWith(version + '\n'))
      ?.slice(version.length)
      .trim() || ''
  )
}
export async function prepareReviewedBatch(work, base, pr) {
  const previous = work.source && JSON.parse(git('show', work.source + ':' + planFile))
  const restore = new Map()
  const additions = new Map()
  const levels = new Map()
  const sources = new Map(work.names.map((name) => [name, []]))
  const prCache = new Map()
  for (const note of await pendingNotes()) {
    const file = '.changeset/' + note.id + '.md'
    const { bump, frozen, remaining } = splitNote(note, work)
    const consumed = [...bump, ...frozen].filter((r) => r.type !== 'none')
    if (consumed.length) {
      const source = changesetSource(note.id, base)
      for (const r of consumed) sources.get(r.name).push(source)
    }
    for (const r of frozen) {
      additions.set(r.name, [...(additions.get(r.name) || []), note.summary])
      levels.set(r.name, [...(levels.get(r.name) || []), r.type])
    }
    if (remaining.length)
      restore.set(
        file,
        remaining.length === note.releases.length ? readFileSync(file, 'utf8') : renderNote(note, remaining),
      )
    if (bump.length) writeFileSync(file, renderNote(note, bump))
    else rmSync(file)
  }
  if (work.names.some((n) => !work.frozen.includes(n))) await versionPackages()
  for (const [file, text] of restore) writeFileSync(file, text)
  for (const name of work.frozen) {
    const file = directory(name) + '/package.json'
    const manifest = read(file)
    const planned = previous.scope.find((p) => p.name === name)?.version
    if (manifest.version !== planned) throw Error('原批次版本与 main 不一致：' + name)
    const target = batchVersion(previous.details[name].previous, planned, levels.get(name) || [])
    if (target === planned) continue
    const log = directory(name) + '/CHANGELOG.md'
    const headings = readFileSync(log, 'utf8').split('\n')
    const current = headings.indexOf('## ' + planned)
    if (current < 0 || headings.includes('## ' + target)) throw Error('无法更新 CHANGELOG 版本：' + name)
    headings[current] = '## ' + target
    writeFileSync(log, headings.join('\n'))
    writeFileSync(file, JSON.stringify({ ...manifest, version: target }, null, 2) + '\n')
  }
  const scope = work.names.map((name) => ({ name, version: read(directory(name) + '/package.json').version }))
  const details = {}
  for (const { name, version } of scope) {
    const frozen = work.frozen.includes(name)
    const prev = manifestAt(base, name).version
    const prior = frozen ? previous.details[name] : undefined
    const changesets = [...(prior?.changesets ?? []), ...sources.get(name)]
    const oldPRs = recordedPRs(work.source, name, prior)
    const prs = sourcePRs(changesets, base, oldPRs, prCache)
    const entries = additions.get(name) || []
    if (frozen) {
      const old = new Set(oldPRs.map((p) => p.number))
      entries.push(...prs.filter((p) => !old.has(p.number)).map((p) => p.title + ' (#' + p.number + ')'))
    }
    if (entries.length) {
      const file = directory(name) + '/CHANGELOG.md'
      writeFileSync(file, addToChangelog(readFileSync(file, 'utf8'), version, entries))
    }
    details[name] = {
      previous: frozen ? previous.details[name].previous : prev,
      changesets,
      prs,
      notes: changelogSection(name, version),
    }
  }
  const companions = { ...previous?.companions }
  for (const p of previous?.scope || []) if (!work.names.includes(p.name)) companions[p.name] = p.version
  const batch = {
    kind: work.kind,
    base,
    scope,
    details,
    companions,
    ...(work.run ? { originalRun: work.run, source: work.source, ...(pr ? { repairPR: pr.number } : {}) } : {}),
  }
  for (const [file, data] of [
    [scopeFile, scope],
    [planFile, batch],
  ])
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
  return batch
}
function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8' }).trim()
}
async function manage() {
  const event = read(env.GITHUB_EVENT_PATH)
  const pr = env.PR_NUMBER ? { number: Number(env.PR_NUMBER) } : undefined
  const refresh = env.MODE === 'build'
  let work = await ordinary(refresh || env.MODE === 'stale' || env.MODE === 'manual-pr')
  const base = git('rev-parse', 'HEAD')
  if (env.MODE === 'stale' && !work.some((item) => item.source === env.RELEASE_SOURCE_SHA)) return
  const selectedRun = env.MODE === 'manual-pr' && event.inputs?.source_run_id
  if (selectedRun) {
    work = work.filter((item) => item.run === selectedRun)
    if (!work.length) throw Error('当前 main 没有待创建发布 PR 的批次：' + selectedRun)
  }
  git('config', 'user.name', 'github-actions[bot]')
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
  gh('auth', 'setup-git')
  for (const item of work) {
    const branch = managedBranch(item.kind, item.run)
    const open = JSON.parse(
      gh('pr', 'list', '--base', 'main', '--head', branch, '--json', 'number,author,headRepositoryOwner'),
    ).filter((p) => p.headRepositoryOwner.login.toLowerCase() === env.GITHUB_REPOSITORY.split('/')[0].toLowerCase())
    if (open.some((p) => p.author.login !== 'app/github-actions' && p.author.login !== 'github-actions[bot]'))
      throw Error('Unexpected managed PR author')
    if (refresh && !open.length) continue
    if (!item.names.length) {
      if (open.length) gh('pr', 'close', String(open[0].number))
      continue
    }
    git('switch', '--detach', base)
    const batch = await prepareReviewedBatch(item, base, pr)
    const title =
      item.kind === 'version' ? 'Version Packages' : (item.replacement ? '替代发布计划 · ' : '恢复发布 · ') + item.run
    git('add', '--', '.changeset', 'packages', 'pnpm-lock.yaml')
    git('commit', '-m', title)
    const ref = 'refs/heads/' + branch
    const old = git('ls-remote', '--heads', 'origin', ref).split(/\s/)[0]
    git('push', '--force-with-lease=' + ref + ':' + old, 'origin', 'HEAD:' + ref)
    api('statuses/' + git('rev-parse', 'HEAD'), {
      state: 'success',
      context: 'yakit-reviewed-batch',
      description: branch,
      target_url: runLink(env.GITHUB_RUN_ID),
    })
    const body = [
      item.run && '原运行 ' + runLink(item.run),
      ...batch.scope.map(
        (p) =>
          '## ' +
          p.name +
          '@' +
          p.version +
          '\n\n' +
          batch.details[p.name].notes +
          '\n\n' +
          batch.details[p.name].prs.map((x) => '- #' + x.number + ' ' + x.title).join('\n'),
      ),
    ]
      .filter(Boolean)
      .join('\n\n')
    const file = env.RUNNER_TEMP + '/batch-pr.md'
    writeFileSync(file, body)
    const url = open.length
      ? gh('pr', 'edit', String(open[0].number), '--title', title, '--body-file', file)
      : gh('pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body-file', file)
    console.log(title, url)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `- [${title}](${url})\n`)
  }
}
if (import.meta.filename === process.argv[1]) await manage()
