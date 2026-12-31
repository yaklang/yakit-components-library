#!/usr/bin/env node
/**
 * sync-npmmirror：npm 发布成功后触发淘宝源（npmmirror）直连同步并短轮询确认。
 *
 * 零第三方依赖，仅使用 Node 22+ 内置 fetch / AbortSignal / fs / path / timers。
 *
 * CI 模式（默认读取 PACKAGE_NAME 与 .release/verified/verification-manifest.json）：
 *   node scripts/release/sync-npmmirror.mjs
 *
 * 本地手动补同步 / 演练：
 *   node scripts/release/sync-npmmirror.mjs --package @yakit-libs/yakit-ui-icons@0.3.9
 *   node scripts/release/sync-npmmirror.mjs --package @yakit-libs/yakit-ui-icons@0.3.9 --dry-run
 *   node scripts/release/sync-npmmirror.mjs --package @yakit-libs/yakit-ui-icons@0.3.9 --strict
 *
 * 可选参数：
 *   --package=<name[@version]>   指定包名（可省略版本，省略时读 packages/<short>/package.json）
 *   --manifest=<path>            verification-manifest.json 路径（默认 .release/verified/verification-manifest.json）
 *   --package-json=<path>        指定 package.json 路径（读取 private、publishConfig.registry 及缺省 version）
 *   --registry=<url>             覆盖目标发布源（非 https://registry.npmjs.org 时自动跳过）
 *   --mirror=<url>               覆盖 npmmirror 直连域名（默认 https://registry-direct.npmmirror.com）
 *   --dry-run                    仅校验范围并打印请求计划，不发起网络请求
 *   --strict                     失败或未确认时返回退出码 1（默认非阻塞返回 0）
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const NAME = 'sync-npmmirror'
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'
export const DEFAULT_MIRROR_REGISTRY = 'https://registry-direct.npmmirror.com'
export const DEFAULT_MANIFEST_PATH = '.release/verified/verification-manifest.json'
export const DEFAULT_POLL_DELAYS_MS = [5000, 5000, 10000]
export const DEFAULT_UPSTREAM_ATTEMPTS = 3
export const DEFAULT_UPSTREAM_DELAY_MS = 3000
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 8000
export const DEFAULT_TRIGGER_TIMEOUT_MS = 15000
export const DEFAULT_TRIGGER_RETRIES = 3
export const DEFAULT_POLL_TIMEOUT_MS = 8000
export const DEFAULT_LOG_TIMEOUT_MS = 5000

const PACKAGE_NAME_SEGMENT = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i
const TERMINAL_TASK_STATES = new Set(['success', 'error', 'timeout'])

function pickNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') return trimmed
    }
  }
  return undefined
}

export function isValidPackageName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 214) return false
  if (name !== name.trim() || /\s/.test(name) || name.includes('..') || name.includes('\\')) return false
  if (name.startsWith('@')) {
    const parts = name.slice(1).split('/')
    return parts.length === 2 && parts.every((part) => PACKAGE_NAME_SEGMENT.test(part))
  }
  return PACKAGE_NAME_SEGMENT.test(name)
}

export function normalizeRegistryOrigin(registry) {
  const raw = pickNonEmpty(registry)
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

export function isOfficialNpmRegistry(registry) {
  return normalizeRegistryOrigin(registry) === DEFAULT_NPM_REGISTRY
}

export function parsePackageSpec(spec) {
  const raw = pickNonEmpty(spec)
  if (!raw) return { name: '', version: '' }
  if (raw.startsWith('@')) {
    const slashIndex = raw.indexOf('/')
    if (slashIndex === -1) return { name: raw, version: '' }
    const atIndex = raw.indexOf('@', slashIndex + 1)
    if (atIndex === -1) return { name: raw, version: '' }
    return { name: raw.slice(0, atIndex), version: raw.slice(atIndex + 1) }
  }
  const atIndex = raw.indexOf('@')
  if (atIndex === -1) return { name: raw, version: '' }
  return { name: raw.slice(0, atIndex), version: raw.slice(atIndex + 1) }
}

export function buildUrls(pkgName, version, options = {}) {
  const npmOrigin = normalizeRegistryOrigin(options.npmRegistry ?? DEFAULT_NPM_REGISTRY) ?? DEFAULT_NPM_REGISTRY
  const mirrorOrigin =
    normalizeRegistryOrigin(options.mirrorRegistry ?? DEFAULT_MIRROR_REGISTRY) ?? DEFAULT_MIRROR_REGISTRY
  const encodedName = encodeURIComponent(pkgName)
  const encodedVersion = encodeURIComponent(version)
  return {
    encodedName,
    encodedVersion,
    upstreamVersionUrl: `${npmOrigin}/${encodedName}/${encodedVersion}`,
    syncTriggerUrl: `${mirrorOrigin}/-/package/${encodedName}/syncs?sync_upstream=true`,
    syncTaskUrl: (taskId) => `${mirrorOrigin}/-/package/${encodedName}/syncs/${encodeURIComponent(taskId)}`,
    syncLogUrl: (taskId) => `${mirrorOrigin}/-/package/${encodedName}/syncs/${encodeURIComponent(taskId)}/log`,
    mirrorVersionUrl: `${mirrorOrigin}/${encodedName}/${encodedVersion}`,
    manualSyncPageUrl: `https://npmmirror.com/sync/${pkgName}`,
  }
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function guessPackageJsonPath(pkgName, cwd = process.cwd()) {
  if (!isValidPackageName(pkgName)) return null
  const shortName = pkgName.startsWith('@') ? pkgName.split('/')[1] : pkgName
  const candidate = resolve(cwd, 'packages', shortName, 'package.json')
  return existsSync(candidate) ? candidate : null
}

function safeReadManifestMetadata(pkgName, explicitPath, cwd) {
  const filePath = explicitPath ? resolve(cwd, explicitPath) : guessPackageJsonPath(pkgName, cwd)
  if (!filePath || !existsSync(filePath)) return null
  try {
    const pkg = readJsonFile(filePath)
    return {
      name: pkg?.name ?? null,
      version: pkg?.version ?? null,
      isPrivate: pkg?.private === true,
      registry: pkg?.publishConfig?.registry ?? null,
      path: filePath,
    }
  } catch {
    return null
  }
}

export function resolveTarget(argv = {}, env = process.env, { cwd = process.cwd() } = {}) {
  const registryOverride = pickNonEmpty(argv.registry)
  const mirrorRegistry = pickNonEmpty(argv.mirror, env.NPMMIRROR_DIRECT_REGISTRY) ?? DEFAULT_MIRROR_REGISTRY
  const dryRun = Boolean(argv.dryRun)
  const strict = Boolean(argv.strict)

  if (pickNonEmpty(argv.package)) {
    const parsed = parsePackageSpec(argv.package)
    const pkgMeta = safeReadManifestMetadata(parsed.name, argv.packageJson, cwd)
    const version = pickNonEmpty(parsed.version, pkgMeta?.version) ?? ''
    const isPrivate = pkgMeta?.isPrivate === true
    const registry = registryOverride ?? pkgMeta?.registry ?? DEFAULT_NPM_REGISTRY
    return {
      name: parsed.name,
      version,
      expectedIntegrity: null,
      isPrivate,
      registry,
      mirrorRegistry,
      source: 'cli',
      dryRun,
      strict,
    }
  }

  const manifestPath = resolve(cwd, pickNonEmpty(argv.manifest) ?? DEFAULT_MANIFEST_PATH)
  const packageName = pickNonEmpty(env.PACKAGE_NAME)
  if (!packageName) {
    return {
      name: '',
      version: '',
      expectedIntegrity: null,
      isPrivate: false,
      registry: registryOverride ?? DEFAULT_NPM_REGISTRY,
      mirrorRegistry,
      source: 'ci',
      dryRun,
      strict,
      loadError: '缺少 PACKAGE_NAME 环境变量，且未通过 --package 指定目标包',
    }
  }
  if (!existsSync(manifestPath)) {
    return {
      name: packageName,
      version: '',
      expectedIntegrity: null,
      isPrivate: false,
      registry: registryOverride ?? DEFAULT_NPM_REGISTRY,
      mirrorRegistry,
      source: 'ci',
      dryRun,
      strict,
      loadError: `未找到验证清单文件：${manifestPath}`,
    }
  }

  let manifest
  try {
    manifest = readJsonFile(manifestPath)
  } catch (error) {
    return {
      name: packageName,
      version: '',
      expectedIntegrity: null,
      isPrivate: false,
      registry: registryOverride ?? DEFAULT_NPM_REGISTRY,
      mirrorRegistry,
      source: 'ci',
      dryRun,
      strict,
      loadError: `解析验证清单失败：${error.message}`,
    }
  }

  const entry = Array.isArray(manifest?.releases) ? manifest.releases.find((item) => item?.name === packageName) : null
  if (!entry) {
    return {
      name: packageName,
      version: '',
      expectedIntegrity: null,
      isPrivate: false,
      registry: registryOverride ?? DEFAULT_NPM_REGISTRY,
      mirrorRegistry,
      source: 'ci',
      dryRun,
      strict,
      loadError: `验证清单中未找到目标包：${packageName}`,
    }
  }

  const pkgMeta = safeReadManifestMetadata(packageName, argv.packageJson, cwd)
  return {
    name: packageName,
    version: pickNonEmpty(entry.version) ?? '',
    expectedIntegrity: pickNonEmpty(entry.tarball?.integrity) ?? null,
    isPrivate: pkgMeta?.isPrivate === true,
    registry: registryOverride ?? pkgMeta?.registry ?? DEFAULT_NPM_REGISTRY,
    mirrorRegistry,
    source: 'ci',
    dryRun,
    strict,
  }
}

export function validateTargetScope(target) {
  if (target?.loadError) return { skip: false, invalid: true, reason: target.loadError }
  if (!isValidPackageName(target?.name)) {
    return { skip: false, invalid: true, reason: `非法 npm 包名：${target?.name || '(空)'}` }
  }
  if (!pickNonEmpty(target?.version)) {
    return { skip: false, invalid: true, reason: `缺少目标版本号：${target.name}` }
  }
  if (target.isPrivate === true) {
    return { skip: true, invalid: false, reason: '私有包（private: true），跳过淘宝源同步' }
  }
  if (target.registry && !isOfficialNpmRegistry(target.registry)) {
    return { skip: true, invalid: false, reason: `非 npm 官方源（${target.registry}），跳过淘宝源同步` }
  }
  if (!normalizeRegistryOrigin(target.mirrorRegistry)) {
    return { skip: false, invalid: true, reason: `非法镜像源地址：${target.mirrorRegistry || '(空)'}` }
  }
  return { skip: false, invalid: false, reason: null }
}

function parseRetryAfterMs(headerValue, fallbackMs) {
  if (!headerValue) return fallbackMs
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(5000, Math.round(seconds * 1000))
  }
  return fallbackMs
}

function describeError(error) {
  if (error?.name === 'TimeoutError') return '请求超时'
  return error?.message || String(error)
}

export async function probeUpstream(urls, options = {}) {
  const {
    name,
    version,
    attempts = DEFAULT_UPSTREAM_ATTEMPTS,
    delayMs = DEFAULT_UPSTREAM_DELAY_MS,
    timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
    fetcher = fetch,
    sleep = delay,
    logger,
  } = options

  let lastReason = '未知错误'
  const totalAttempts = Math.max(1, attempts)
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    try {
      const response = await fetcher(urls.upstreamVersionUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (response.ok) {
        const data = await response.json()
        if (data?.name === name && data?.version === version) {
          logger?.info?.(`npm 官方源已确认 ${name}@${version} 可见（第 ${attempt} 次探测）`)
          return { ready: true, attempts: attempt, reason: null }
        }
        lastReason = `元数据不匹配（返回 ${data?.name}@${data?.version}）`
      } else {
        lastReason = `HTTP ${response.status}`
      }
    } catch (error) {
      lastReason = describeError(error)
    }

    if (attempt < totalAttempts) {
      logger?.info?.(`npm 官方源暂未就绪（${lastReason}），${delayMs}ms 后重试（${attempt}/${totalAttempts}）`)
      await sleep(delayMs)
    }
  }

  return { ready: false, attempts: totalAttempts, reason: lastReason }
}

export async function triggerMirrorSync(urls, options = {}) {
  const {
    retries = DEFAULT_TRIGGER_RETRIES,
    timeoutMs = DEFAULT_TRIGGER_TIMEOUT_MS,
    fetcher = fetch,
    sleep = delay,
    logger,
  } = options

  let lastReason = '未知错误'
  const totalAttempts = Math.max(1, retries)
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    try {
      const response = await fetcher(urls.syncTriggerUrl, {
        method: 'PUT',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await response.text()
      if (response.ok) {
        let json = null
        try {
          json = text ? JSON.parse(text) : null
        } catch {
          json = null
        }
        const taskId = pickNonEmpty(json?.id, json?.logId) ?? null
        const state = pickNonEmpty(json?.state) ?? null
        const logUrl = taskId ? urls.syncLogUrl(taskId) : null
        logger?.info?.(
          `已触发淘宝源同步（HTTP ${response.status}${taskId ? `，taskId=${taskId}` : ''}${state ? `，state=${state}` : ''}）`,
        )
        if (logUrl) logger?.info?.(`同步日志：${logUrl}`)
        return { ok: true, status: response.status, taskId, state, logUrl, attempts: attempt, reason: null }
      }

      lastReason = `HTTP ${response.status}`
      const retryable = response.status === 429 || response.status >= 500
      if (!retryable) {
        return {
          ok: false,
          status: response.status,
          taskId: null,
          state: null,
          logUrl: null,
          attempts: attempt,
          reason: lastReason,
        }
      }
      if (attempt < totalAttempts) {
        const waitMs = parseRetryAfterMs(
          response.headers?.get?.('retry-after'),
          Math.min(5000, 1000 * 2 ** (attempt - 1)),
        )
        logger?.warn?.(`触发淘宝源同步返回 ${lastReason}，${waitMs}ms 后重试（${attempt}/${totalAttempts}）`)
        await sleep(waitMs)
      }
    } catch (error) {
      lastReason = describeError(error)
      if (attempt < totalAttempts) {
        const waitMs = Math.min(5000, 1000 * 2 ** (attempt - 1))
        logger?.warn?.(`触发淘宝源同步异常（${lastReason}），${waitMs}ms 后重试（${attempt}/${totalAttempts}）`)
        await sleep(waitMs)
      }
    }
  }

  return {
    ok: false,
    status: null,
    taskId: null,
    state: null,
    logUrl: null,
    attempts: totalAttempts,
    reason: lastReason,
  }
}

export async function checkMirrorVersion(urls, options = {}) {
  const { name, version, expectedIntegrity = null, timeoutMs = DEFAULT_POLL_TIMEOUT_MS, fetcher = fetch } = options
  try {
    const response = await fetcher(urls.mirrorVersionUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404) {
      return { found: false, status: 404, integrityMismatch: false, error: null }
    }
    if (!response.ok) {
      return { found: false, status: response.status, integrityMismatch: false, error: `HTTP ${response.status}` }
    }
    const data = await response.json()
    if (data?.name !== name || data?.version !== version) {
      return {
        found: false,
        status: response.status,
        integrityMismatch: false,
        error: `元数据不匹配（返回 ${data?.name}@${data?.version}）`,
      }
    }
    const actualIntegrity = pickNonEmpty(data?.dist?.integrity) ?? null
    if (expectedIntegrity && actualIntegrity !== expectedIntegrity) {
      return {
        found: false,
        status: response.status,
        integrityMismatch: true,
        actualIntegrity,
        error: `integrity 不一致（期望 ${expectedIntegrity}，实际 ${actualIntegrity ?? '(空)'}）`,
      }
    }
    return { found: true, status: response.status, integrityMismatch: false, integrity: actualIntegrity, error: null }
  } catch (error) {
    return { found: false, status: null, integrityMismatch: false, error: describeError(error) }
  }
}

export async function checkSyncTaskState(taskUrl, options = {}) {
  const { timeoutMs = DEFAULT_LOG_TIMEOUT_MS, fetcher = fetch } = options
  if (!taskUrl) return null
  try {
    const response = await fetcher(taskUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    const data = await response.json()
    return {
      state: pickNonEmpty(data?.state) ?? null,
      logUrl: pickNonEmpty(data?.logUrl) ?? null,
    }
  } catch {
    return null
  }
}

export async function fetchLogTail(logUrl, options = {}) {
  const { timeoutMs = DEFAULT_LOG_TIMEOUT_MS, maxLines = 10, fetcher = fetch } = options
  if (!logUrl) return null
  try {
    const response = await fetcher(logUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    const text = await response.text()
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter(Boolean)
    if (lines.length === 0) return null
    return lines.slice(-maxLines).join('\n')
  } catch {
    return null
  }
}

export function buildManualCommand(name, version) {
  return `node scripts/release/sync-npmmirror.mjs --package ${name}${version ? `@${version}` : ''}`
}

export async function syncPackageToNpmmirror(target, options = {}) {
  const {
    fetcher = fetch,
    sleep = delay,
    logger,
    pollDelaysMs = DEFAULT_POLL_DELAYS_MS,
    upstreamAttempts = DEFAULT_UPSTREAM_ATTEMPTS,
    upstreamDelayMs = DEFAULT_UPSTREAM_DELAY_MS,
    upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
    triggerRetries = DEFAULT_TRIGGER_RETRIES,
    triggerTimeoutMs = DEFAULT_TRIGGER_TIMEOUT_MS,
    pollTimeoutMs = DEFAULT_POLL_TIMEOUT_MS,
    logTimeoutMs = DEFAULT_LOG_TIMEOUT_MS,
  } = options

  const startMs = Date.now()
  const scope = validateTargetScope(target)
  if (scope.invalid) {
    return {
      ok: false,
      status: 'invalid',
      name: target?.name ?? '',
      version: target?.version ?? '',
      reason: scope.reason,
      elapsedMs: Date.now() - startMs,
    }
  }
  if (scope.skip) {
    logger?.info?.(`跳过 ${target.name}@${target.version}：${scope.reason}`)
    return {
      ok: true,
      status: 'skipped',
      name: target.name,
      version: target.version,
      reason: scope.reason,
      elapsedMs: Date.now() - startMs,
    }
  }

  const urls = buildUrls(target.name, target.version, {
    npmRegistry: target.registry ?? DEFAULT_NPM_REGISTRY,
    mirrorRegistry: target.mirrorRegistry ?? DEFAULT_MIRROR_REGISTRY,
  })
  const manualCmd = buildManualCommand(target.name, target.version)

  if (target.dryRun) {
    logger?.info?.(`[dry-run] 目标：${target.name}@${target.version}`)
    logger?.info?.(`[dry-run] 上游检查：GET ${urls.upstreamVersionUrl}`)
    logger?.info?.(`[dry-run] 触发同步：PUT ${urls.syncTriggerUrl}`)
    logger?.info?.(`[dry-run] 同步确认：GET ${urls.mirrorVersionUrl}（最多 ${pollDelaysMs.length} 次）`)
    return {
      ok: true,
      status: 'dry-run',
      name: target.name,
      version: target.version,
      urls,
      manualCmd,
      elapsedMs: Date.now() - startMs,
    }
  }

  const upstream = await probeUpstream(urls, {
    name: target.name,
    version: target.version,
    attempts: upstreamAttempts,
    delayMs: upstreamDelayMs,
    timeoutMs: upstreamTimeoutMs,
    fetcher,
    sleep,
    logger,
  })
  if (!upstream.ready) {
    logger?.warn?.(
      `npm 官方源经 ${upstream.attempts} 次探测暂未确认 ${target.name}@${target.version} 可见（${upstream.reason}），仍继续尝试触发淘宝源同步`,
    )
  }

  const trigger = await triggerMirrorSync(urls, {
    retries: triggerRetries,
    timeoutMs: triggerTimeoutMs,
    fetcher,
    sleep,
    logger,
  })
  if (!trigger.ok) {
    return {
      ok: false,
      status: 'trigger-failed',
      name: target.name,
      version: target.version,
      reason: `触发淘宝源同步失败：${trigger.reason}`,
      probes: 0,
      taskId: null,
      logUrl: null,
      logTail: null,
      manualCmd,
      manualSyncPageUrl: urls.manualSyncPageUrl,
      elapsedMs: Date.now() - startMs,
    }
  }

  let currentTaskId = trigger.taskId
  let currentLogUrl = trigger.logUrl
  let retriggered = false
  let lastPollReason = '404'

  for (let i = 0; i < pollDelaysMs.length; i += 1) {
    const waitMs = pollDelaysMs[i]
    if (waitMs > 0) await sleep(waitMs)
    const probeNumber = i + 1
    const check = await checkMirrorVersion(urls, {
      name: target.name,
      version: target.version,
      expectedIntegrity: target.expectedIntegrity,
      timeoutMs: pollTimeoutMs,
      fetcher,
    })

    if (check.found) {
      logger?.info?.(
        `淘宝源已确认 ${target.name}@${target.version} 同步成功（第 ${probeNumber} 次探测${target.expectedIntegrity ? '，integrity 一致' : ''}）`,
      )
      return {
        ok: true,
        status: 'synced',
        name: target.name,
        version: target.version,
        probes: probeNumber,
        retriggered,
        taskId: currentTaskId,
        logUrl: currentLogUrl,
        manualCmd,
        manualSyncPageUrl: urls.manualSyncPageUrl,
        elapsedMs: Date.now() - startMs,
      }
    }

    if (check.integrityMismatch) {
      return {
        ok: false,
        status: 'integrity-mismatch',
        name: target.name,
        version: target.version,
        reason: check.error,
        probes: probeNumber,
        retriggered,
        taskId: currentTaskId,
        logUrl: currentLogUrl,
        logTail: await fetchLogTail(currentLogUrl, { timeoutMs: logTimeoutMs, fetcher }),
        manualCmd,
        manualSyncPageUrl: urls.manualSyncPageUrl,
        elapsedMs: Date.now() - startMs,
      }
    }

    lastPollReason = check.error ?? `HTTP ${check.status ?? 'unknown'}`
    logger?.info?.(
      `第 ${probeNumber}/${pollDelaysMs.length} 次探测暂未命中 ${target.name}@${target.version}（${lastPollReason}）`,
    )

    if (probeNumber < pollDelaysMs.length && !retriggered && currentTaskId) {
      const task = await checkSyncTaskState(urls.syncTaskUrl(currentTaskId), { timeoutMs: logTimeoutMs, fetcher })
      if (task?.state && TERMINAL_TASK_STATES.has(task.state)) {
        logger?.warn?.(`同步任务 ${currentTaskId} 状态已为 ${task.state}，但新版仍未出现，补发 1 次同步请求`)
        const retryTrigger = await triggerMirrorSync(urls, {
          retries: 1,
          timeoutMs: triggerTimeoutMs,
          fetcher,
          sleep,
          logger,
        })
        retriggered = true
        if (retryTrigger.ok && retryTrigger.taskId) {
          currentTaskId = retryTrigger.taskId
          currentLogUrl = retryTrigger.logUrl
        }
      }
    }
  }

  const logTail = await fetchLogTail(currentLogUrl, { timeoutMs: logTimeoutMs, fetcher })
  return {
    ok: false,
    status: 'unconfirmed',
    name: target.name,
    version: target.version,
    reason: `已探测 ${pollDelaysMs.length} 次仍未确认 ${target.name}@${target.version} 上架（最后状态：${lastPollReason}）；同步任务仍在淘宝源后台继续执行`,
    probes: pollDelaysMs.length,
    retriggered,
    taskId: currentTaskId,
    logUrl: currentLogUrl,
    logTail,
    manualCmd,
    manualSyncPageUrl: urls.manualSyncPageUrl,
    elapsedMs: Date.now() - startMs,
  }
}

export function formatSummaryMarkdown(result) {
  const pkgLabel = result.name ? `${result.name}${result.version ? `@${result.version}` : ''}` : '(未知包)'
  const lines = ['### 淘宝源（npmmirror）同步', '']
  if (result.status === 'synced') {
    lines.push(`- 状态：成功（第 ${result.probes} 次探测命中，耗时 ${(result.elapsedMs / 1000).toFixed(1)}s）`)
  } else if (result.status === 'skipped') {
    lines.push(`- 状态：已跳过（${result.reason}）`)
  } else if (result.status === 'dry-run') {
    lines.push('- 状态：演练模式（未发起网络请求）')
  } else {
    lines.push(`- 状态：告警（未阻断发布）— ${result.reason}`)
  }
  lines.push(`- 目标包：\`${pkgLabel}\``)
  if (result.logUrl) lines.push(`- 同步日志：[查看 npmmirror 日志](${result.logUrl})`)
  if (!result.ok && result.manualCmd) lines.push(`- 手动补同步：\`${result.manualCmd}\``)
  if (!result.ok && result.manualSyncPageUrl) lines.push(`- 网页入口：[npmmirror 同步页](${result.manualSyncPageUrl})`)
  return lines.join('\n') + '\n'
}

export function parseArgv(tokens) {
  const argv = {}
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token.startsWith('--')) continue
    const body = token.slice(2)
    if (body === 'dry-run') {
      argv.dryRun = true
      continue
    }
    if (body === 'strict') {
      argv.strict = true
      continue
    }
    const eq = body.indexOf('=')
    if (eq !== -1) {
      const key = body.slice(0, eq).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      argv[key] = body.slice(eq + 1)
      continue
    }
    const key = body.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    const next = tokens[i + 1]
    if (next && !next.startsWith('--')) {
      argv[key] = next
      i += 1
    } else {
      argv[key] = 'true'
    }
  }
  return argv
}

function writeWarningAnnotation(message) {
  const singleLine = String(message).replace(/\r?\n/g, ' ')
  console.warn(`::warning::${singleLine}`)
}

export async function main(argv = {}, deps = {}) {
  const env = deps.env ?? process.env
  const logger = deps.logger ?? {
    info: (...args) => console.log(`[${NAME}] INFO  ${args.join(' ')}`),
    warn: (...args) => console.warn(`[${NAME}] WARN  ${args.join(' ')}`),
    error: (...args) => console.error(`[${NAME}] ERROR ${args.join(' ')}`),
  }
  const writeSummary =
    deps.writeSummary ??
    ((markdown) => {
      if (env.GITHUB_STEP_SUMMARY) {
        try {
          appendFileSync(env.GITHUB_STEP_SUMMARY, '\n' + markdown)
        } catch (error) {
          logger.warn(`写入 GITHUB_STEP_SUMMARY 失败：${describeError(error)}`)
        }
      }
    })
  const warnAnnotation = deps.warnAnnotation ?? writeWarningAnnotation

  let target
  let result
  try {
    target = resolveTarget(argv, env, { cwd: deps.cwd ?? process.cwd() })
    result = await syncPackageToNpmmirror(target, {
      fetcher: deps.fetcher ?? fetch,
      sleep: deps.sleep ?? delay,
      logger,
      pollDelaysMs: deps.pollDelaysMs,
      upstreamAttempts: deps.upstreamAttempts,
      upstreamDelayMs: deps.upstreamDelayMs,
      upstreamTimeoutMs: deps.upstreamTimeoutMs,
      triggerRetries: deps.triggerRetries,
      triggerTimeoutMs: deps.triggerTimeoutMs,
      pollTimeoutMs: deps.pollTimeoutMs,
      logTimeoutMs: deps.logTimeoutMs,
    })
  } catch (error) {
    result = {
      ok: false,
      status: 'error',
      name: target?.name ?? '',
      version: target?.version ?? '',
      reason: `同步脚本异常：${describeError(error)}`,
      manualCmd: target?.name ? buildManualCommand(target.name, target.version) : null,
      manualSyncPageUrl: target?.name ? `https://npmmirror.com/sync/${target.name}` : null,
      elapsedMs: 0,
    }
  }

  if (!result.ok) {
    const hints = [result.reason]
    if (result.logUrl) hints.push(`日志：${result.logUrl}`)
    if (result.manualCmd) hints.push(`手动补同步：${result.manualCmd}`)
    if (result.manualSyncPageUrl) hints.push(`网页：${result.manualSyncPageUrl}`)
    warnAnnotation(hints.join(' | '))
    if (result.logTail) {
      logger.warn(`同步日志末尾：\n${result.logTail}`)
    }
  }

  writeSummary(formatSummaryMarkdown(result))
  return { ...result, exitCode: !result.ok && Boolean(target?.strict || argv.strict) ? 1 : 0 }
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : ''
if (invoked && invoked === fileURLToPath(import.meta.url)) {
  const argv = parseArgv(process.argv.slice(2))
  const result = await main(argv)
  if (result.exitCode !== 0) process.exitCode = result.exitCode
}
