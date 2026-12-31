#!/usr/bin/env node
/**
 * release-notify：Publish Yakit UI packages 发版完成后发送飞书群通知。
 *
 * 零第三方依赖，仅使用 Node 22+ 内置 fetch / crypto / fs / path / url。
 *
 * GitHub 配置：
 *   Secrets:
 *     RELEASE_NOTIFY_WEBHOOK_URL  飞书自定义机器人 Webhook URL（必填；未配置时自动跳过）
 *     RELEASE_NOTIFY_SECRET       开启「签名校验」时填写
 *   Variables:
 *     RELEASE_NOTIFY_KEYWORD      开启「自定义关键词」时填写（拼到标题 / 文本前）
 *     RELEASE_NOTIFY_MSG_TYPE     interactive（卡片 2.0，默认）| text
 *   可选环境变量:
 *     RELEASE_NOTIFY_TIMEOUT_MS   请求超时毫秒数（默认 10000）
 *     RELEASE_NOTIFY_RETRIES      仅 429 / 11232 限流重试次数（默认 3）
 *     RELEASE_NOTIFY_TZ           探活消息时区（默认 Asia/Shanghai）
 *
 * CLI:
 *   node scripts/ci/release-notify.mjs                           # 在 Actions 中读取事件并发送
 *   node scripts/ci/release-notify.mjs --probe                   # 发送连通性测试消息
 *   node scripts/ci/release-notify.mjs --probe --dry-run         # 打印探活消息 JSON
 *   node scripts/ci/release-notify.mjs --run-id=123456 --dry-run # 按指定发布运行预览卡片
 *   node scripts/ci/release-notify.mjs --event-file=./ev.json --dry-run
 *   node scripts/ci/release-notify.mjs --event-json='{...}' --dry-run
 *   node scripts/ci/release-notify.mjs --release-file=./rel.json --dry-run
 *   cat ev.json | node scripts/ci/release-notify.mjs --stdin --dry-run
 */

import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = 'release-notify'
const GITHUB_API_ORIGIN = 'https://api.github.com'
const PUBLISH_WORKFLOW_NAME = 'Publish Yakit UI packages'
const PUBLISH_WORKFLOW_PATH = '.github/workflows/publish.yml'
const BATCH_FILE = '.changeset/release-batch.json'
const MAX_BODY_BYTES = 20 * 1024
const RATE_LIMIT_CODE = 11232
const FEISHU_ERROR = {
  9499: '请求体格式错误或超过 20KB',
  11232: '触发频率限流',
  19021: '签名不匹配或时间戳超过 1 小时',
  19022: 'IP 不在白名单',
  19024: '未命中自定义关键词',
}

export const PACKAGES = [
  {
    name: '@yakit-libs/yakit-ui-icons',
    key: 'icons',
    shortName: 'Icons',
    dir: 'packages/yakit-ui-icons',
    releaseJob: 'release-icons',
  },
  {
    name: '@yakit-libs/yakit-ui',
    key: 'ui',
    shortName: 'UI',
    dir: 'packages/yakit-ui',
    releaseJob: 'release-ui',
  },
]

const STORYBOOK_ZIP_PATTERN = /^storybook-ui-.*\.zip$/i
const NPMMIRROR_DIRECT_ORIGIN = 'https://registry-direct.npmmirror.com'
const NPMMIRROR_SYNC_PAGE_ORIGIN = 'https://npmmirror.com/sync'

function readFeishuCode(json) {
  const raw = json?.code ?? json?.StatusCode
  if (raw === undefined || raw === null || raw === '') return undefined
  const num = Number(raw)
  return Number.isFinite(num) ? num : undefined
}

// ---------------------------------------------------------------- 工具

/** CI 上未配置的 secret 是空字符串而不是 undefined，`??` 兜不住，必须统一走这里 */
export function pickNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') return trimmed
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'boolean') return value
  }
  return undefined
}

export function parseNumber(value, fallback) {
  const raw = pickNonEmpty(value)
  if (raw === undefined) return fallback
  const num = Number(raw)
  return Number.isFinite(num) ? num : fallback
}

export function parseBoolean(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value !== 'string') return false
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

/** 官方口径：key = timestamp + 换行 + secret，对空字符串做 HmacSHA256，再 base64 */
export function buildSign(secret, timestampSec) {
  return createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest('base64')
}

/** 日志里不能出现完整 webhook（公开仓库的 Actions 日志任何人可见） */
export function maskUrl(url) {
  const value = pickNonEmpty(url)
  if (!value) return '(未配置 webhook)'
  const match = String(value).match(
    /^(https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/)([0-9a-f]{4})[0-9a-f]{4}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/?(?:[?#].*)?$/i,
  )
  return match ? `${match[1]}${match[2]}****` : '(webhook 已隐藏)'
}

export function formatTime(iso, timeZone = process.env.RELEASE_NOTIFY_TZ || 'Asia/Shanghai') {
  if (!iso) return '未知时间'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function escapeMarkdownLinkLabel(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function neutralizeAngles(text, plainText) {
  return plainText
    ? String(text).replace(/</g, '＜').replace(/>/g, '＞')
    : String(text).replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function stripUnclosedBacktick(text) {
  const count = (text.match(/`/g) ?? []).length
  if (count % 2 === 0) return text
  const last = text.lastIndexOf('`')
  return last >= 0 ? text.slice(0, last).trimEnd() : text
}

function stripUnclosedMarkdownLink(text) {
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '`') {
      const endTick = text.indexOf('`', i + 1)
      if (endTick === -1) return text.slice(0, i).trimEnd()
      i = endTick + 1
      continue
    }
    if (ch !== '[') {
      i += 1
      continue
    }

    const openBracket = i
    let j = i + 1
    let closeBracket = -1
    while (j < text.length) {
      const inner = text[j]
      if (inner === '\\') {
        j += 2
        continue
      }
      if (inner === '`') {
        const endTick = text.indexOf('`', j + 1)
        if (endTick === -1) return text.slice(0, openBracket).trimEnd()
        j = endTick + 1
        continue
      }
      if (inner === ']') {
        closeBracket = j
        break
      }
      j += 1
    }

    if (closeBracket === -1) {
      return text.slice(0, openBracket).trimEnd()
    }

    if (text[closeBracket + 1] !== '(') {
      i = closeBracket + 1
      continue
    }

    let k = closeBracket + 2
    let depth = 1
    let closeParen = -1
    while (k < text.length) {
      const urlChar = text[k]
      if (urlChar === '\\') {
        k += 2
        continue
      }
      if (urlChar === '(') {
        depth += 1
      } else if (urlChar === ')') {
        depth -= 1
        if (depth === 0) {
          closeParen = k
          break
        }
      }
      k += 1
    }

    if (closeParen === -1) {
      return text.slice(0, openBracket).trimEnd()
    }
    i = closeParen + 1
  }
  return text
}

function sliceLineSafely(line, limit) {
  if (limit <= 0) return ''
  let clipped = line.slice(0, limit).trimEnd()
  clipped = stripUnclosedBacktick(clipped)
  clipped = stripUnclosedMarkdownLink(clipped).replace(/[\s,，、;；:：]+$/, '')
  return clipped
}

// ---------------------------------------------------------------- GitHub API

function parseNextLink(linkHeader) {
  if (!linkHeader) return null
  const match = String(linkHeader).match(/<([^>]+)>;\s*rel="next"/)
  if (!match) return null
  try {
    const parsed = new URL(match[1])
    return parsed.origin === GITHUB_API_ORIGIN ? parsed.toString() : null
  } catch {
    return null
  }
}

export async function githubApi(endpoint, options = {}) {
  const {
    token,
    accept = 'application/vnd.github+json',
    fetchImpl = fetch,
    timeoutMs = 10000,
    allowNotFound = false,
    raw = false,
  } = options
  const rawEndpoint = String(endpoint ?? '')
  let url
  if (rawEndpoint.startsWith('/') && !rawEndpoint.startsWith('//')) {
    url = `${GITHUB_API_ORIGIN}${rawEndpoint}`
  } else {
    let parsed
    try {
      parsed = new URL(rawEndpoint)
    } catch {
      throw new Error(`非法的 GitHub API 地址：${rawEndpoint}`)
    }
    if (parsed.origin !== GITHUB_API_ORIGIN) {
      throw new Error(`拒绝访问非 GitHub API 域名：${parsed.origin}`)
    }
    url = parsed.toString()
  }
  const headers = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'yakit-release-notify',
  }
  const safeToken = pickNonEmpty(token)
  if (safeToken) headers.Authorization = `Bearer ${safeToken}`

  const response = await fetchImpl(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (allowNotFound && response.status === 404) return null
  if (!response.ok) {
    throw new Error(`GitHub API 请求失败：HTTP ${response.status} (${endpoint})`)
  }
  const data = raw ? await response.text() : await response.json()
  return { data, headers: response.headers }
}

export async function listRunJobs(repo, runId, runAttempt, options = {}) {
  const attemptPath = runAttempt ? `/attempts/${runAttempt}` : ''
  let nextUrl = `/repos/${repo}/actions/runs/${runId}${attemptPath}/jobs?per_page=100`
  const jobs = []
  while (nextUrl) {
    const result = await githubApi(nextUrl, options)
    if (!result) break
    if (Array.isArray(result.data?.jobs)) jobs.push(...result.data.jobs)
    nextUrl = parseNextLink(result.headers?.get?.('link'))
  }
  return jobs
}

async function fetchRepoFile(repo, filePath, ref, options = {}) {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/')
  const result = await githubApi(`/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, {
    ...options,
    accept: 'application/vnd.github.raw+json',
    allowNotFound: true,
    raw: true,
  })
  return result ? result.data : null
}

async function fetchBatchAt(repo, ref, options = {}) {
  if (!ref) return null
  const text = await fetchRepoFile(repo, BATCH_FILE, ref, options)
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function fetchPackageVersionAt(repo, pkgDir, ref, options = {}) {
  if (!ref) return null
  const text = await fetchRepoFile(repo, `${pkgDir}/package.json`, ref, options)
  if (!text) return null
  try {
    const json = JSON.parse(text)
    return pickNonEmpty(json?.version) ?? null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- Changelog 处理

export function extractChangelogSection(changelogText, version) {
  if (!changelogText || !version) return ''
  const escaped = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lines = String(changelogText).replace(/\r\n/g, '\n').split('\n')
  const headingPattern = new RegExp(`^##\\s+${escaped}\\s*$`)
  const start = lines.findIndex((line) => headingPattern.test(line.trim()))
  if (start === -1) return ''
  const endRelative = lines.slice(start + 1).findIndex((line) => /^##\s+/.test(line.trim()))
  const end = endRelative === -1 ? lines.length : start + 1 + endRelative
  return lines
    .slice(start + 1, end)
    .join('\n')
    .trim()
}

export function formatChangesetNotes(rawNotes, options = {}) {
  const { maxChars = 450, maxLines = 8, changelogUrl, plainText = false } = options
  const normalized = String(rawNotes ?? '').replace(/\r\n/g, '\n')
  const cleanedLines = []
  let previousBlank = true

  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim()
    if (/^###\s+(?:Major|Minor|Patch)\s+Changes\s*$/i.test(trimmed)) continue
    if (trimmed === '') {
      if (!previousBlank) {
        cleanedLines.push('')
        previousBlank = true
      }
      continue
    }

    let line = rawLine.trimEnd()
    line = line.replace(/^(\s*)[-*]\s+[0-9a-f]{7,40}:\s*(?:[-*]\s+)?/i, '$1- ')
    const headingMatch = line.match(/^\s*#{1,6}\s+(.*)$/)
    if (headingMatch) {
      const text = headingMatch[1].trim()
      line = plainText ? text : `**${text}**`
    }
    line = neutralizeAngles(line, plainText)
    cleanedLines.push(line)
    previousBlank = false
  }

  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === '') {
    cleanedLines.pop()
  }

  if (cleanedLines.length === 0) return '- 暂无变更说明'

  const output = []
  let usedChars = 0
  let truncated = false
  const effectiveMaxLines = Math.max(1, maxLines)
  const effectiveMaxChars = Math.max(20, maxChars)

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const line = cleanedLines[i]
    if (line === '') {
      if (output.length > 0 && output.length < effectiveMaxLines) {
        output.push('')
      }
      continue
    }

    const nonEmptyCount = output.filter((item) => item !== '').length
    if (nonEmptyCount >= effectiveMaxLines) {
      truncated = true
      break
    }

    const remainingChars = effectiveMaxChars - usedChars
    if (remainingChars <= 0) {
      truncated = true
      break
    }

    if (line.length <= remainingChars) {
      output.push(line)
      usedChars += line.length + 1
      continue
    }

    const clipped = sliceLineSafely(line, remainingChars)
    if (clipped) {
      output.push(`${clipped}……`)
    } else if (output.length > 0) {
      const lastIndex = output.length - 1
      if (!output[lastIndex].endsWith('……')) output[lastIndex] = `${output[lastIndex]}……`
    }
    truncated = true
    break
  }

  while (output.length > 0 && output[output.length - 1] === '') {
    output.pop()
  }

  if (truncated) {
    const lastIndex = output.length - 1
    if (lastIndex >= 0 && !output[lastIndex].endsWith('……')) {
      output[lastIndex] = `${output[lastIndex]}……`
    }
    if (changelogUrl) {
      output.push(plainText ? `完整变更记录：${changelogUrl}` : `[查看完整变更记录](${changelogUrl})`)
    }
  }

  return output.length > 0 ? output.join('\n') : '- 暂无变更说明'
}

function buildChangelogUrl(repo, pkgDir, version) {
  const anchor = String(version ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
  return `https://github.com/${repo}/blob/main/${pkgDir}/CHANGELOG.md#${anchor}`
}

function extractStorybookAsset(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : []
  const zip = assets.find(
    (asset) => STORYBOOK_ZIP_PATTERN.test(asset?.name ?? '') && pickNonEmpty(asset?.browser_download_url),
  )
  if (!zip) return null
  return { name: zip.name, url: zip.browser_download_url }
}

function batchHasPackageVersion(batch, name, version) {
  return Boolean(batch?.scope?.some((item) => item?.name === name && item?.version === version))
}

// ---------------------------------------------------------------- 淘宝源状态探测

export async function checkNpmmirrorVersion(name, version, options = {}) {
  const { fetchImpl = fetch, timeoutMs = 8000, logger } = options
  if (!name || !version) return false
  const url = `${NPMMIRROR_DIRECT_ORIGIN}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)),
    })
    if (!response.ok) {
      logger?.warn?.(`淘宝源暂未查到 ${name}@${version}：HTTP ${response.status}`)
      return false
    }
    const data = await response.json()
    const matched = data?.name === name && data?.version === version
    if (!matched) {
      logger?.warn?.(`淘宝源返回版本不匹配：期望 ${name}@${version}，实际 ${data?.name}@${data?.version}`)
    }
    return matched
  } catch (error) {
    logger?.warn?.(`查询淘宝源 ${name}@${version} 失败：${error?.name === 'TimeoutError' ? '请求超时' : '网络异常'}`)
    return false
  }
}

export function formatNpmmirrorStatus(packages, options = {}) {
  const { plainText = false } = options
  const list = Array.isArray(packages) ? packages : []
  const syncUrl = (pkg) => `${NPMMIRROR_SYNC_PAGE_ORIGIN}/${pkg.name}`
  const syncedCount = list.filter((pkg) => pkg?.npmmirrorSynced === true).length

  if (list.length > 0 && syncedCount === list.length) {
    return plainText ? '淘宝源：更新成功' : '**淘宝源**：<font color="green">更新成功</font>'
  }

  if (list.length === 1) {
    const url = syncUrl(list[0])
    return plainText
      ? `淘宝源：更新失败，建议手动更新一下（${url}）`
      : `**淘宝源**：<font color="orange">更新失败，建议手动更新一下</font>（[前往同步](${url})）`
  }

  if (syncedCount === 0) {
    if (plainText) {
      const links = list.map((pkg) => `${pkg.shortName}: ${syncUrl(pkg)}`).join('，')
      return `淘宝源：更新失败，建议手动更新一下（${links}）`
    }
    const links = list.map((pkg) => `[${pkg.shortName} 同步](${syncUrl(pkg)})`).join(' · ')
    return `**淘宝源**：<font color="orange">更新失败，建议手动更新一下</font>（${links}）`
  }

  if (plainText) {
    const items = list
      .map((pkg) =>
        pkg?.npmmirrorSynced === true
          ? `${pkg.shortName} 更新成功`
          : `${pkg.shortName} 更新失败，建议手动更新一下（${syncUrl(pkg)}）`,
      )
      .join('；')
    return `淘宝源：${items}`
  }

  const items = list
    .map((pkg) =>
      pkg?.npmmirrorSynced === true
        ? `${pkg.shortName} <font color="green">更新成功</font>`
        : `${pkg.shortName} <font color="orange">更新失败，建议手动更新一下</font>（[${pkg.shortName} 同步](${syncUrl(pkg)})）`,
    )
    .join('；')
  return `**淘宝源**：${items}`
}

// ---------------------------------------------------------------- 发版上下文解析

function isPublishRun(run) {
  return run?.path === PUBLISH_WORKFLOW_PATH || run?.name === PUBLISH_WORKFLOW_NAME
}

export async function resolveReleaseContext(options = {}) {
  const { event, repo: repoInput, runId: runIdInput, token, fetchImpl = fetch, timeoutMs = 10000, logger } = options
  const repo = pickNonEmpty(repoInput, event?.repository?.full_name, event?.workflow_run?.repository?.full_name)
  if (!repo) throw new Error('缺少仓库信息（GITHUB_REPOSITORY）')

  const apiOptions = { token, fetchImpl, timeoutMs }
  let run = event?.workflow_run ?? null
  const explicitRunId = pickNonEmpty(runIdInput)

  if (!run) {
    if (!explicitRunId) {
      return { skipped: true, reason: '未提供 workflow_run 事件或 run_id' }
    }
    if (!/^[1-9]\d*$/.test(String(explicitRunId))) {
      throw new Error(`无效的 run_id：${explicitRunId}`)
    }
    const fetched = await githubApi(`/repos/${repo}/actions/runs/${explicitRunId}`, apiOptions)
    run = fetched.data
  }

  if (!isPublishRun(run)) {
    return { skipped: true, reason: `运行 ${run?.id ?? ''} 不属于 ${PUBLISH_WORKFLOW_NAME}` }
  }
  if (run.conclusion !== 'success') {
    return { skipped: true, reason: `发布运行 ${run.id} 状态为 ${run.conclusion ?? 'unknown'}，跳过通知` }
  }
  if (run.head_branch !== 'main') {
    return { skipped: true, reason: `发布运行 ${run.id} 分支为 ${run.head_branch ?? 'unknown'}（非 main），跳过通知` }
  }

  const jobs = await listRunJobs(repo, run.id, run.run_attempt, apiOptions)
  const releasedDefs = PACKAGES.filter((pkg) =>
    jobs.some((job) => job?.name === pkg.releaseJob && job?.conclusion === 'success'),
  )
  if (releasedDefs.length === 0) {
    logger?.info?.(`运行 ${run.id} 未完成任何正式包发布（release-icons / release-ui），跳过`)
    return { skipped: true, reason: '本次运行未发布包' }
  }

  const batchAtHead = await fetchBatchAt(repo, run.head_sha, apiOptions)
  const packages = []
  let offlineDocs = null

  for (const def of releasedDefs) {
    const scopeMatch = batchAtHead?.scope?.find((item) => item?.name === def.name)
    let version = pickNonEmpty(scopeMatch?.version) ?? null
    if (!version) {
      version = await fetchPackageVersionAt(repo, def.dir, run.head_sha, apiOptions)
    }
    if (!version) {
      throw new Error(`无法确定 ${def.name} 在 ${run.head_sha} 上的发布版本`)
    }

    const tag = `${def.name}@${version}`
    const releaseResult = await githubApi(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, {
      ...apiOptions,
      allowNotFound: true,
    })
    const release = releaseResult?.data ?? null
    const targetSha = pickNonEmpty(release?.target_commitish)

    let notes = ''
    if (batchHasPackageVersion(batchAtHead, def.name, version)) {
      notes = pickNonEmpty(batchAtHead?.details?.[def.name]?.notes) ?? ''
    }
    if (!notes && targetSha && targetSha !== run.head_sha) {
      const targetBatch = await fetchBatchAt(repo, targetSha, apiOptions)
      if (batchHasPackageVersion(targetBatch, def.name, version)) {
        notes = pickNonEmpty(targetBatch?.details?.[def.name]?.notes) ?? ''
      }
    }
    if (!notes) {
      const changelogRef = targetSha || run.head_sha
      const changelogText = await fetchRepoFile(repo, `${def.dir}/CHANGELOG.md`, changelogRef, apiOptions)
      notes = extractChangelogSection(changelogText, version)
    }
    if (!notes) {
      notes = pickNonEmpty(release?.body) ?? ''
    }

    if (!offlineDocs) {
      offlineDocs = extractStorybookAsset(release)
    }

    const npmmirrorSynced = await checkNpmmirrorVersion(def.name, version, {
      fetchImpl,
      timeoutMs: Math.min(timeoutMs, 8000),
      logger,
    })

    packages.push({
      name: def.name,
      shortName: def.shortName,
      version,
      notes,
      changelogUrl: buildChangelogUrl(repo, def.dir, version),
      npmmirrorSynced,
    })
  }

  return {
    skipped: false,
    repo,
    runId: String(run.id),
    packages,
    offlineDocs,
  }
}

// ---------------------------------------------------------------- 消息构造

function defaultLimits(packageCount) {
  return packageCount > 1 ? { maxLines: 5, maxChars: 280 } : { maxLines: 8, maxChars: 450 }
}

function buildTitle(packages) {
  return `组件库发版完成 · ${packages.map((pkg) => `${pkg.shortName} v${pkg.version}`).join(' + ')}`
}

export function buildCard(releaseData, options = {}) {
  const { msgType = 'interactive' } = options
  const packages = Array.isArray(releaseData?.packages) ? releaseData.packages : []
  if (packages.length === 0) {
    throw new Error('发版数据缺少 packages')
  }

  const limits = defaultLimits(packages.length)
  const maxLines = options.maxLines ?? limits.maxLines
  const maxChars = options.maxChars ?? limits.maxChars
  const isDual = packages.length > 1
  const title = buildTitle(packages)
  const installCmd = `pnpm add ${packages.map((pkg) => `${pkg.name}@${pkg.version}`).join(' ')}`
  const offlineDocs = releaseData?.offlineDocs ?? null

  if (msgType === 'text') {
    const versionText = packages.map((pkg) => `${pkg.name}@${pkg.version}`).join('、')
    const notesText = isDual
      ? packages
          .map((pkg) => {
            const formatted = formatChangesetNotes(pkg.notes, {
              maxChars,
              maxLines,
              changelogUrl: pkg.changelogUrl,
              plainText: true,
            })
            return `${pkg.name}\n${formatted}`
          })
          .join('\n\n')
      : formatChangesetNotes(packages[0].notes, {
          maxChars,
          maxLines,
          changelogUrl: packages[0].changelogUrl,
          plainText: true,
        })
    const docsText = offlineDocs?.name && offlineDocs?.url ? `${offlineDocs.name} (${offlineDocs.url})` : '暂无'
    const npmmirrorText = formatNpmmirrorStatus(packages, { plainText: true })
    const lines = [
      title,
      `包版本：${versionText}`,
      `安装命令：${installCmd}`,
      npmmirrorText,
      `本次变更：\n${notesText}`,
      `离线文档：${docsText}`,
    ]
    const text = lines.join('\n').replace(/</g, '＜').replace(/>/g, '＞')
    return { msg_type: 'text', content: { text } }
  }

  const versionMarkdown = `**包版本**：${packages.map((pkg) => `\`${pkg.name}@${pkg.version}\``).join('、')}`
  const installMarkdown = `**安装命令**：\`${installCmd}\``
  const npmmirrorMarkdown = formatNpmmirrorStatus(packages)
  const changesBody = isDual
    ? packages
        .map((pkg) => {
          const formatted = formatChangesetNotes(pkg.notes, {
            maxChars,
            maxLines,
            changelogUrl: pkg.changelogUrl,
          })
          return `**\`${pkg.name}\`**\n${formatted}`
        })
        .join('\n\n')
    : formatChangesetNotes(packages[0].notes, {
        maxChars,
        maxLines,
        changelogUrl: packages[0].changelogUrl,
      })
  const changesMarkdown = `**本次变更**：\n${changesBody}`
  const docsMarkdown =
    offlineDocs?.name && offlineDocs?.url
      ? `**离线文档**：[${escapeMarkdownLinkLabel(offlineDocs.name)}](${offlineDocs.url})`
      : '**离线文档**：暂无'

  const contents = [versionMarkdown, installMarkdown, npmmirrorMarkdown, changesMarkdown, docsMarkdown]
  const elements = contents.map((content, index) => ({
    tag: 'markdown',
    content,
    text_align: 'left',
    text_size: 'normal',
    margin: index === contents.length - 1 ? '0px 0px 0px 0px' : '0px 0px 8px 0px',
  }))

  return {
    msg_type: 'interactive',
    card: {
      schema: '2.0',
      config: {
        update_multi: true,
        enable_forward: true,
        summary: { content: title },
      },
      header: {
        title: { tag: 'plain_text', content: title },
        template: 'green',
        padding: '12px 12px 12px 12px',
      },
      body: {
        direction: 'vertical',
        padding: '12px 12px 12px 12px',
        elements,
      },
    },
  }
}

export function buildBoundedCard(releaseData, options = {}) {
  const { msgType = 'interactive', secret, keyword, now = Date.now(), maxBytes = MAX_BODY_BYTES } = options
  const count = Array.isArray(releaseData?.packages) ? releaseData.packages.length : 1
  const base = defaultLimits(count)
  const candidates = [
    { maxChars: options.maxChars ?? base.maxChars, maxLines: options.maxLines ?? base.maxLines },
    { maxChars: 240, maxLines: 4 },
    { maxChars: 140, maxLines: 3 },
    { maxChars: 80, maxLines: 2 },
    { maxChars: 40, maxLines: 1 },
  ]

  let card = null
  for (const candidate of candidates) {
    card = buildCard(releaseData, { msgType, maxChars: candidate.maxChars, maxLines: candidate.maxLines })
    const preview = decoratePayload(card, { secret, keyword, now })
    if (Buffer.byteLength(JSON.stringify(preview), 'utf8') <= maxBytes) {
      return card
    }
  }
  return card
}

export function decoratePayload(payload, { secret, keyword, now = Date.now() } = {}) {
  const body = structuredClone(payload)
  const safeKeyword = pickNonEmpty(keyword)

  if (safeKeyword) {
    if (body.msg_type === 'text' && body.content?.text) {
      if (!body.content.text.includes(safeKeyword)) {
        body.content = { ...body.content, text: `${safeKeyword} ${body.content.text}` }
      }
    } else if (body.msg_type === 'interactive' && body.card?.header?.title?.content) {
      const title = body.card.header.title.content
      if (!title.includes(safeKeyword)) {
        body.card = {
          ...body.card,
          header: { ...body.card.header, title: { ...body.card.header.title, content: `${safeKeyword} ${title}` } },
        }
      }
    }
  }

  const safeSecret = pickNonEmpty(secret)
  if (safeSecret) {
    const timestampSec = Math.floor(now / 1000)
    body.timestamp = String(timestampSec)
    body.sign = buildSign(safeSecret, timestampSec)
  }

  return body
}

// ---------------------------------------------------------------- 发送

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export async function sendToFeishu(payload, options = {}) {
  const {
    webhookUrl,
    secret,
    keyword,
    timeoutMs = 10000,
    retries = 3,
    fetchImpl = fetch,
    logger,
    now = Date.now(),
    sleepFn = sleep,
  } = options

  if (!webhookUrl) return { ok: false, reason: '缺少飞书 webhook 地址' }

  const body = decoratePayload(payload, { secret, keyword, now })
  const raw = JSON.stringify(body)
  const size = Buffer.byteLength(raw, 'utf8')
  if (size > MAX_BODY_BYTES) {
    return { ok: false, reason: `请求体 ${size} 字节，超过飞书 20KB 限制` }
  }

  let lastReason = '未知错误'
  const maxAttempts = Math.max(1, retries)
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: raw,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await response.text()
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }

      const code = readFeishuCode(json)
      if (code === 0) {
        logger?.info?.(`发送成功（第 ${attempt} 次，${size} 字节，${maskUrl(webhookUrl)}）`)
        return { ok: true, attempts: attempt, code: 0 }
      }

      // 只有 429 / 11232 表示飞书未收下，可以安全重试。
      const retryable = response.status === 429 || code === RATE_LIMIT_CODE
      const hint = FEISHU_ERROR[code]
      // 服务端消息可能回显凭据；仅记录状态、错误码与本地固定说明。
      lastReason = `HTTP ${response.status}${code === undefined ? '' : `，飞书错误码 ${code}`}${hint ? `：${hint}` : ''}`
      if (!retryable) {
        logger?.error?.(`发送失败且不可重试：${lastReason}`)
        return { ok: false, attempts: attempt, reason: lastReason }
      }

      const retryAfter = Number(response.headers?.get?.('retry-after') ?? 0)
      const waitMs = retryAfter > 0 ? retryAfter * 1000 : Math.min(8000, 1000 * 2 ** (attempt - 1))
      logger?.warn?.(`${lastReason}，${waitMs}ms 后重试（${attempt}/${maxAttempts}）`)
      await sleepFn(waitMs)
    } catch (error) {
      // fetch 的异常原文可能包含完整 URL，不写入日志或返回给调用方。
      lastReason =
        error?.name === 'TimeoutError' ? `请求超时 ${timeoutMs}ms` : '网络请求失败，请检查 webhook 地址及网络连接'
      logger?.error?.(`网络异常 ${lastReason}，不再重试，避免飞书已收下后重复发卡片`)
      return { ok: false, attempts: attempt, reason: lastReason }
    }
  }
  return { ok: false, attempts: maxAttempts, reason: lastReason }
}

// ---------------------------------------------------------------- 配置与入口

export function resolveConfig(argv = {}, env = process.env) {
  const mode = String(pickNonEmpty(argv.mode, env.RELEASE_NOTIFY_MODE) ?? '').toLowerCase()
  const rawMsgType = String(pickNonEmpty(argv.msgType, env.RELEASE_NOTIFY_MSG_TYPE) ?? 'interactive').toLowerCase()
  return {
    webhookUrl: pickNonEmpty(argv.webhookUrl, env.RELEASE_NOTIFY_WEBHOOK_URL),
    secret: pickNonEmpty(argv.secret, env.RELEASE_NOTIFY_SECRET),
    keyword: pickNonEmpty(argv.keyword, env.RELEASE_NOTIFY_KEYWORD),
    msgType: rawMsgType === 'text' ? 'text' : 'interactive',
    timeoutMs: parseNumber(env.RELEASE_NOTIFY_TIMEOUT_MS, 10000),
    retries: parseNumber(env.RELEASE_NOTIFY_RETRIES, 3),
    timeZone: pickNonEmpty(env.RELEASE_NOTIFY_TZ) || 'Asia/Shanghai',
    dryRun: Boolean(argv.dryRun) || parseBoolean(env.RELEASE_NOTIFY_DRY_RUN),
    probe: Boolean(argv.probe) || mode === 'probe',
    mode,
    runId: pickNonEmpty(argv.runId, env.RELEASE_NOTIFY_RUN_ID),
    repo: pickNonEmpty(argv.repo, env.GITHUB_REPOSITORY),
    token: pickNonEmpty(argv.token, env.GITHUB_TOKEN),
    eventFile: pickNonEmpty(argv.eventFile, env.GITHUB_EVENT_PATH),
    eventJson: pickNonEmpty(argv.eventJson),
    releaseFile: pickNonEmpty(argv.releaseFile),
    useStdin: Boolean(argv.stdin),
  }
}

function parseArgv(tokens) {
  const argv = {}
  for (const token of tokens) {
    if (!token.startsWith('--')) continue
    const body = token.slice(2)
    if (body === 'dry-run') {
      argv.dryRun = true
      continue
    }
    if (body === 'stdin') {
      argv.stdin = true
      continue
    }
    if (body === 'probe') {
      argv.probe = true
      continue
    }
    const eq = body.indexOf('=')
    const key = eq === -1 ? body : body.slice(0, eq)
    const value = eq === -1 ? 'true' : body.slice(eq + 1)
    argv[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
  }
  return argv
}

function readEventSource(config) {
  if (config.eventJson) return config.eventJson
  if (config.eventFile) return readFileSync(config.eventFile, 'utf8')
  if (config.useStdin) return readFileSync(0, 'utf8')
  return null
}

export async function main(argv = {}, deps = {}) {
  const env = deps.env ?? process.env
  const config = resolveConfig(argv, env)
  const logger = deps.logger ?? {
    info: (...a) => console.log(`[${NAME}] INFO  ${a.join(' ')}`),
    warn: (...a) => console.error(`[${NAME}] WARN  ${a.join(' ')}`),
    error: (...a) => console.error(`[${NAME}] ERROR ${a.join(' ')}`),
  }
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? Date.now()
  const print = deps.print ?? ((text) => console.log(text))

  if (config.probe) {
    const probeMessage = {
      msg_type: 'text',
      content: {
        text: `[${NAME}] 连通性测试：看到这条消息说明 webhook 与签名配置正确（${formatTime(new Date(now).toISOString(), config.timeZone)}）`,
      },
    }
    if (config.dryRun || !config.webhookUrl) {
      const preview = decoratePayload(probeMessage, { secret: config.secret, keyword: config.keyword, now })
      logger.info(`[dry-run] 将发送到 ${maskUrl(config.webhookUrl)}`)
      print(JSON.stringify(preview, null, 2))
      return { ok: true, dryRun: true, probe: true, payload: preview }
    }
    const probeResult = await sendToFeishu(probeMessage, {
      webhookUrl: config.webhookUrl,
      secret: config.secret,
      keyword: config.keyword,
      timeoutMs: config.timeoutMs,
      retries: config.retries,
      fetchImpl,
      logger,
      now,
      sleepFn: deps.sleepFn,
    })
    return { ...probeResult, probe: true }
  }

  let releaseData
  if (config.releaseFile) {
    releaseData = JSON.parse(readFileSync(config.releaseFile, 'utf8'))
  } else {
    let event = null
    if (!config.runId) {
      const raw = readEventSource(config)
      if (raw) {
        try {
          event = typeof raw === 'object' ? raw : JSON.parse(raw)
        } catch {
          throw new Error(`事件数据不是合法 JSON：${String(raw).slice(0, 120)}`)
        }
      }
    }
    releaseData = await resolveReleaseContext({
      event,
      repo: config.repo,
      runId: config.runId,
      token: config.token,
      fetchImpl,
      timeoutMs: config.timeoutMs,
      logger,
    })
    if (releaseData.skipped) {
      logger.info(releaseData.reason)
      return { skipped: true, reason: releaseData.reason }
    }
  }

  const message = buildBoundedCard(releaseData, {
    msgType: config.msgType,
    secret: config.secret,
    keyword: config.keyword,
    now,
  })

  if (config.dryRun || !config.webhookUrl) {
    const preview = decoratePayload(message, { secret: config.secret, keyword: config.keyword, now })
    logger.info(`[dry-run] 将发送到 ${maskUrl(config.webhookUrl)}`)
    print(JSON.stringify(preview, null, 2))
    return { ok: true, dryRun: true, releaseData, payload: preview }
  }

  const result = await sendToFeishu(message, {
    webhookUrl: config.webhookUrl,
    secret: config.secret,
    keyword: config.keyword,
    timeoutMs: config.timeoutMs,
    retries: config.retries,
    fetchImpl,
    logger,
    now,
    sleepFn: deps.sleepFn,
  })
  return { ...result, releaseData }
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : ''
if (invoked && invoked === fileURLToPath(import.meta.url)) {
  const argv = parseArgv(process.argv.slice(2))
  try {
    const result = await main(argv)
    if (result?.ok === false) process.exitCode = 1
  } catch (error) {
    console.error(`[${NAME}] ERROR ${error.stack ?? error.message}`)
    process.exitCode = 1
  }
}
