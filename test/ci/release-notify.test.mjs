import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  buildBoundedCard,
  buildCard,
  buildSign,
  checkNpmmirrorVersion,
  extractChangelogSection,
  formatChangesetNotes,
  formatNpmmirrorStatus,
  githubApi,
  listRunJobs,
  main,
  maskUrl,
  sendToFeishu,
} from '../../scripts/ci/release-notify.mjs'
import {
  assertCredentialFree,
  extractWorkflowJobs,
  isFullShaActionReference,
  thirdPartyActionReferences,
} from '../release/helpers/release-contracts.mjs'

const readWorkflow = (name) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')

const SAMPLE_WEBHOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/12345678-1234-1234-1234-1234567890ab'
const REPO = 'yaklang/yakit-components-library'

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function textResponse(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  })
}

function createSilentLogger() {
  const entries = []
  return {
    entries,
    info: (msg) => entries.push({ level: 'info', msg }),
    warn: (msg) => entries.push({ level: 'warn', msg }),
    error: (msg) => entries.push({ level: 'error', msg }),
  }
}

// ---------------------------------------------------------------- 工作流契约

test('release-notify workflow follows repository security and trigger contracts', () => {
  const source = readWorkflow('release-notify.yml')
  assertCredentialFree('release-notify.yml', source)
  assert.match(source, /^permissions:\s*\{\}\s*$/m)
  assert.match(source, /workflow_run:/)
  assert.match(source, /-\s*Publish Yakit UI packages/)
  assert.match(source, /types:\s*\n\s*-\s*completed/)
  assert.match(source, /workflow_dispatch:/)
  assert.doesNotMatch(source, /id-token:\s*write/)
  assert.doesNotMatch(source, /contents:\s*write/)
  assert.doesNotMatch(source, /pull_request_target/)

  const jobs = extractWorkflowJobs(source)
  assert.deepEqual([...jobs.keys()], ['notify'])
  const notifyJob = jobs.get('notify')
  assert.match(notifyJob, /actions:\s*read/)
  assert.match(notifyJob, /contents:\s*read/)

  const refs = thirdPartyActionReferences(source)
  assert.ok(refs.length > 0)
  assert.deepEqual(
    refs.filter((ref) => !isFullShaActionReference(ref)),
    [],
  )
  assert.deepEqual(refs, [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
  ])

  const runBlocks = [...source.matchAll(/run:\s*\|?\s*\n([\s\S]*?)(?=\n      - |\n  [a-z]|$)/g)].map((m) => m[1])
  for (const block of runBlocks) {
    assert.doesNotMatch(block, /\$\{\{\s*secrets\./)
  }

  assert.match(notifyJob, /if \[ -z "\$RELEASE_NOTIFY_WEBHOOK_URL" \] && \[ "\$DRY_RUN" != "true" \]/)
  assert.match(notifyJob, /echo "skip=true" >> "\$GITHUB_OUTPUT"/)
})

// ---------------------------------------------------------------- Changeset / Changelog

test('formatChangesetNotes strips headings, commit hashes, double bullets and angle brackets', () => {
  const raw = [
    '### Patch Changes',
    '',
    '- 104f28d: 新增 `FileJson2Outlined` 图标，支持 <at id=all> 与 <Button> 配合使用。',
    '- fe5d979: - 更新 11 个 Outline 图标的圆点细节。',
    '  - 同步 `CVEOutlined` 的新来源节点。',
  ].join('\n')

  const formatted = formatChangesetNotes(raw, { maxChars: 500, maxLines: 10 })
  assert.doesNotMatch(formatted, /Patch Changes/)
  assert.doesNotMatch(formatted, /104f28d|fe5d979/)
  assert.doesNotMatch(formatted, /-\s+-/)
  assert.doesNotMatch(formatted, /<at id=all>|<Button>/)
  assert.match(formatted, /&lt;at id=all&gt;/)
  assert.match(formatted, /&lt;Button&gt;/)
  assert.match(formatted, /^- 新增 `FileJson2Outlined`/m)
  assert.match(formatted, /^- 更新 11 个 Outline/m)
})

test('formatChangesetNotes truncates cleanly without leaving unclosed backticks', () => {
  const raw = [
    '### Minor Changes',
    '',
    '- 12dfa14: 新增表单组件 `Checkbox`、`CheckboxGroup`、`Radio`、`RadioButton`、`YakitRadioButtons`、`Select` 和 `Switch`。',
    '- 12dfa14: 第二条说明内容，这里用来触发行数或字数上限截断。',
  ].join('\n')
  const url = 'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui/CHANGELOG.md#030'
  const formatted = formatChangesetNotes(raw, { maxChars: 24, maxLines: 2, changelogUrl: url })
  assert.match(formatted, /……/)
  assert.match(
    formatted,
    /\[查看完整变更记录\]\(https:\/\/github\.com\/yaklang\/yakit-components-library\/blob\/main\/packages\/yakit-ui\/CHANGELOG\.md#030\)/,
  )
  const backticks = (formatted.split('\n')[0].match(/`/g) ?? []).length
  assert.equal(backticks % 2, 0)
})

test('formatChangesetNotes cleans unclosed inline Markdown links when truncating', () => {
  const url = 'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui/CHANGELOG.md#030'

  const midUrl = formatChangesetNotes(
    '- [feat] 详见 [说明](https://example.com/a) 和 [图标包更新记录](https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#036)',
    { maxChars: 65, maxLines: 2, changelogUrl: url },
  )
  const midUrlFirstLine = midUrl.split('\n')[0]
  assert.match(midUrlFirstLine, /\[feat\]/)
  assert.match(midUrlFirstLine, /\[说明\]\(https:\/\/example\.com\/a\)/)
  assert.doesNotMatch(midUrlFirstLine, /图标包更新记录/)
  assert.doesNotMatch(midUrlFirstLine, /\]\($|https:\/\/github\.com/)
  assert.match(midUrlFirstLine, /……$/)

  const midLabel = formatChangesetNotes(
    '- 详见 [说明](https://example.com/a) 和 [图标包更新记录](https://example.com/b)',
    { maxChars: 42, maxLines: 2, changelogUrl: url },
  )
  const midLabelFirstLine = midLabel.split('\n')[0]
  assert.match(midLabelFirstLine, /\[说明\]\(https:\/\/example\.com\/a\)/)
  assert.doesNotMatch(midLabelFirstLine, /\[图标包/)
  assert.match(midLabelFirstLine, /……$/)
})

test('githubApi restricts requests to https://api.github.com and listRunJobs ignores untrusted pagination links', async () => {
  let fetchCalled = false
  const neverFetch = async () => {
    fetchCalled = true
    return jsonResponse({})
  }

  await assert.rejects(
    githubApi('https://evil.example/repos/a/b', { token: 'secret-token', fetchImpl: neverFetch }),
    /非 GitHub API 域名/,
  )
  await assert.rejects(
    githubApi('//evil.example/repos/a/b', { token: 'secret-token', fetchImpl: neverFetch }),
    /非法的 GitHub API 地址/,
  )
  assert.equal(fetchCalled, false)

  const seenUrls = []
  const okResult = await githubApi('/repos/yaklang/yakit-components-library', {
    token: 'tok',
    fetchImpl: async (url) => {
      seenUrls.push(url)
      return jsonResponse({ ok: true })
    },
  })
  assert.deepEqual(okResult.data, { ok: true })
  assert.deepEqual(seenUrls, ['https://api.github.com/repos/yaklang/yakit-components-library'])

  const apiResult = await githubApi('https://api.github.com/repos/yaklang/yakit-components-library/releases', {
    token: 'tok',
    fetchImpl: async (url) => {
      seenUrls.push(url)
      return jsonResponse([])
    },
  })
  assert.deepEqual(apiResult.data, [])
  assert.equal(seenUrls[1], 'https://api.github.com/repos/yaklang/yakit-components-library/releases')

  const pagedUrls = []
  const jobs = await listRunJobs(REPO, 555, 1, {
    token: 'secret-token',
    fetchImpl: async (url) => {
      pagedUrls.push(url)
      if (pagedUrls.length === 1) {
        return jsonResponse({ jobs: [{ name: 'release-icons', conclusion: 'success' }] }, 200, {
          link: `<https://api.github.com/repos/${REPO}/actions/runs/555/attempts/1/jobs?per_page=100&page=2>; rel="next"`,
        })
      }
      return jsonResponse({ jobs: [{ name: 'release-ui', conclusion: 'skipped' }] }, 200, {
        link: '<https://evil.example/steal-token>; rel="next"',
      })
    },
  })
  assert.equal(jobs.length, 2)
  assert.deepEqual(pagedUrls, [
    `https://api.github.com/repos/${REPO}/actions/runs/555/attempts/1/jobs?per_page=100`,
    `https://api.github.com/repos/${REPO}/actions/runs/555/attempts/1/jobs?per_page=100&page=2`,
  ])
})

test('extractChangelogSection returns only the requested version section', () => {
  const changelog = [
    '# @yakit-libs/yakit-ui-icons',
    '',
    '## 0.3.8',
    '',
    '### Patch Changes',
    '',
    '- 104f28d: 新增 `FileJson2Outlined`',
    '',
    '## 0.3.7',
    '',
    '### Patch Changes',
    '',
    '- 251610f: 新增 4 个图标',
  ].join('\n')

  assert.equal(extractChangelogSection(changelog, '0.3.8'), '### Patch Changes\n\n- 104f28d: 新增 `FileJson2Outlined`')
  assert.equal(extractChangelogSection(changelog, '0.3.7'), '### Patch Changes\n\n- 251610f: 新增 4 个图标')
  assert.equal(extractChangelogSection(changelog, '0.3.9'), '')
})

// ---------------------------------------------------------------- 卡片构建

test('buildCard emits 5-element card with green npmmirror status for single-package release', () => {
  const card = buildCard({
    packages: [
      {
        name: '@yakit-libs/yakit-ui-icons',
        shortName: 'Icons',
        version: '0.3.8',
        npmmirrorSynced: true,
        notes: '### Patch Changes\n\n- 104f28d: 新增 `FileJson2Outlined` 图标。',
        changelogUrl:
          'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#038',
      },
    ],
    offlineDocs: {
      name: 'storybook-ui-0.3.0-icons-0.3.8.zip',
      url: 'https://github.com/yaklang/yakit-components-library/releases/download/tag/storybook-ui-0.3.0-icons-0.3.8.zip',
    },
  })

  assert.equal(card.msg_type, 'interactive')
  assert.equal(card.card.schema, '2.0')
  assert.equal(card.card.header.template, 'green')
  assert.equal(card.card.header.title.content, '组件库发版完成 · Icons v0.3.8')

  const elements = card.card.body.elements
  assert.equal(elements.length, 5)
  assert.ok(elements.every((el) => el.tag === 'markdown'))
  assert.equal(elements[0].content, '**包版本**：`@yakit-libs/yakit-ui-icons@0.3.8`')
  assert.equal(elements[1].content, '**安装命令**：`pnpm add @yakit-libs/yakit-ui-icons@0.3.8`')
  assert.equal(elements[2].content, '**淘宝源**：<font color="green">更新成功</font>')
  assert.equal(elements[3].content, '**本次变更**：\n- 新增 `FileJson2Outlined` 图标。')
  assert.equal(
    elements[4].content,
    '**离线文档**：[storybook-ui-0.3.0-icons-0.3.8.zip](https://github.com/yaklang/yakit-components-library/releases/download/tag/storybook-ui-0.3.0-icons-0.3.8.zip)',
  )
  assert.equal(elements[0].margin, '0px 0px 8px 0px')
  assert.equal(elements[4].margin, '0px 0px 0px 0px')
})

test('buildCard merges dual-package release into one card with shared install command, npmmirror status and docs', () => {
  const card = buildCard({
    packages: [
      {
        name: '@yakit-libs/yakit-ui-icons',
        shortName: 'Icons',
        version: '0.3.8',
        npmmirrorSynced: true,
        notes: '### Patch Changes\n\n- 104f28d: 新增 `ClockCogOutlined`。',
        changelogUrl:
          'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#038',
      },
      {
        name: '@yakit-libs/yakit-ui',
        shortName: 'UI',
        version: '0.4.0',
        npmmirrorSynced: false,
        notes: '### Minor Changes\n\n- abcdef1: 新增 `Modal` 组件。',
        changelogUrl:
          'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui/CHANGELOG.md#040',
      },
    ],
    offlineDocs: {
      name: 'storybook-ui-0.4.0-icons-0.3.8.zip',
      url: 'https://github.com/yaklang/yakit-components-library/releases/download/tag/storybook-ui-0.4.0-icons-0.3.8.zip',
    },
  })

  assert.equal(card.card.header.title.content, '组件库发版完成 · Icons v0.3.8 + UI v0.4.0')
  const elements = card.card.body.elements
  assert.equal(elements.length, 5)
  assert.equal(elements[0].content, '**包版本**：`@yakit-libs/yakit-ui-icons@0.3.8`、`@yakit-libs/yakit-ui@0.4.0`')
  assert.equal(
    elements[1].content,
    '**安装命令**：`pnpm add @yakit-libs/yakit-ui-icons@0.3.8 @yakit-libs/yakit-ui@0.4.0`',
  )
  assert.equal(
    elements[2].content,
    '**淘宝源**：Icons <font color="green">更新成功</font>；UI <font color="orange">更新失败，建议手动更新一下</font>（[UI 同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui)）',
  )
  assert.equal(
    elements[3].content,
    '**本次变更**：\n**`@yakit-libs/yakit-ui-icons`**\n- 新增 `ClockCogOutlined`。\n\n**`@yakit-libs/yakit-ui`**\n- 新增 `Modal` 组件。',
  )
  assert.equal(
    elements[4].content,
    '**离线文档**：[storybook-ui-0.4.0-icons-0.3.8.zip](https://github.com/yaklang/yakit-components-library/releases/download/tag/storybook-ui-0.4.0-icons-0.3.8.zip)',
  )
})

test('formatNpmmirrorStatus and checkNpmmirrorVersion cover success, failure, partial and error states', async () => {
  const iconsPkg = { name: '@yakit-libs/yakit-ui-icons', shortName: 'Icons' }
  const uiPkg = { name: '@yakit-libs/yakit-ui', shortName: 'UI' }

  assert.equal(
    formatNpmmirrorStatus([{ ...iconsPkg, npmmirrorSynced: false }]),
    '**淘宝源**：<font color="orange">更新失败，建议手动更新一下</font>（[前往同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui-icons)）',
  )
  assert.equal(
    formatNpmmirrorStatus([
      { ...iconsPkg, npmmirrorSynced: false },
      { ...uiPkg, npmmirrorSynced: false },
    ]),
    '**淘宝源**：<font color="orange">更新失败，建议手动更新一下</font>（[Icons 同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui-icons) · [UI 同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui)）',
  )
  assert.equal(
    formatNpmmirrorStatus(
      [
        { ...iconsPkg, npmmirrorSynced: true },
        { ...uiPkg, npmmirrorSynced: false },
      ],
      { plainText: true },
    ),
    '淘宝源：Icons 更新成功；UI 更新失败，建议手动更新一下（https://npmmirror.com/sync/@yakit-libs/yakit-ui）',
  )

  const logger = createSilentLogger()
  assert.equal(
    await checkNpmmirrorVersion(iconsPkg.name, '0.3.9', {
      logger,
      fetchImpl: async () => jsonResponse({ name: iconsPkg.name, version: '0.3.9' }),
    }),
    true,
  )
  assert.equal(
    await checkNpmmirrorVersion(iconsPkg.name, '0.3.9', {
      logger,
      fetchImpl: async () => jsonResponse({ name: iconsPkg.name, version: '0.3.8' }),
    }),
    false,
  )
  assert.equal(
    await checkNpmmirrorVersion(iconsPkg.name, '0.3.9', {
      logger,
      fetchImpl: async () => new Response(null, { status: 404 }),
    }),
    false,
  )
  assert.equal(
    await checkNpmmirrorVersion(iconsPkg.name, '0.3.9', {
      logger,
      fetchImpl: async () => {
        throw new Error('network down')
      },
    }),
    false,
  )
})

test('buildCard supports text mode and neutralizes angle brackets', () => {
  const payload = buildCard(
    {
      packages: [
        {
          name: '@yakit-libs/yakit-ui-icons',
          shortName: 'Icons',
          version: '0.3.8',
          npmmirrorSynced: false,
          notes: '### Patch Changes\n\n- 104f28d: 测试 <at id=all>',
          changelogUrl:
            'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#038',
        },
      ],
      offlineDocs: null,
    },
    { msgType: 'text' },
  )

  assert.equal(payload.msg_type, 'text')
  assert.doesNotMatch(payload.content.text, /<at id=all>/)
  assert.match(payload.content.text, /＜at id=all＞/)
  assert.match(payload.content.text, /^组件库发版完成 · Icons v0\.3\.8\n包版本：/m)
  assert.match(payload.content.text, /淘宝源：更新失败，建议手动更新一下/)
  assert.match(payload.content.text, /离线文档：暂无/)
})

test('buildBoundedCard shrinks oversized notes under Feishu 20KB limit', () => {
  const hugeNotes = Array.from({ length: 400 }, (_, i) => `- 1234567: ${'很长的变更描述'.repeat(15)} #${i}`).join('\n')
  const card = buildBoundedCard({
    packages: [
      {
        name: '@yakit-libs/yakit-ui',
        shortName: 'UI',
        version: '0.4.0',
        npmmirrorSynced: true,
        notes: hugeNotes,
        changelogUrl:
          'https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui/CHANGELOG.md#040',
      },
    ],
    offlineDocs: {
      name: 'storybook-ui-0.4.0-icons-0.3.8.zip',
      url: 'https://example.com/storybook.zip',
    },
  })
  assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 20 * 1024)
  assert.match(card.card.body.elements[3].content, /……/)
})

// ---------------------------------------------------------------- 签名与发送

test('buildSign matches Feishu HmacSHA256 specification and maskUrl hides hook token', () => {
  const secret = 'my-secret'
  const ts = 1700000000
  const expected = createHmac('sha256', `${ts}\n${secret}`).update('').digest('base64')
  assert.equal(buildSign(secret, ts), expected)
  assert.equal(maskUrl(SAMPLE_WEBHOOK), 'https://open.feishu.cn/open-apis/bot/v2/hook/1234****')
  assert.equal(maskUrl('https://example.com/secret-hook'), '(webhook 已隐藏)')
  assert.equal(maskUrl(''), '(未配置 webhook)')
})

test('sendToFeishu retries on 11232/429 and does not retry on 19021 or network errors', async () => {
  const logger = createSilentLogger()
  const sleeps = []
  let calls = 0

  const rateLimitResult = await sendToFeishu(
    { msg_type: 'text', content: { text: 'hello' } },
    {
      webhookUrl: SAMPLE_WEBHOOK,
      retries: 3,
      logger,
      sleepFn: async (ms) => sleeps.push(ms),
      fetchImpl: async () => {
        calls += 1
        return calls === 1 ? jsonResponse({ code: 11232 }, 429) : jsonResponse({ code: 0 })
      },
    },
  )
  assert.equal(rateLimitResult.ok, true)
  assert.equal(rateLimitResult.attempts, 2)
  assert.deepEqual(sleeps, [1000])

  let nonRetryCalls = 0
  const authResult = await sendToFeishu(
    { msg_type: 'text', content: { text: 'hello' } },
    {
      webhookUrl: SAMPLE_WEBHOOK,
      retries: 3,
      logger,
      fetchImpl: async () => {
        nonRetryCalls += 1
        return jsonResponse({ code: 19021, msg: `echo ${SAMPLE_WEBHOOK}` })
      },
    },
  )
  assert.equal(authResult.ok, false)
  assert.equal(nonRetryCalls, 1)
  assert.ok(!authResult.reason.includes(SAMPLE_WEBHOOK))

  let networkCalls = 0
  const networkResult = await sendToFeishu(
    { msg_type: 'text', content: { text: 'hello' } },
    {
      webhookUrl: SAMPLE_WEBHOOK,
      retries: 3,
      logger,
      fetchImpl: async () => {
        networkCalls += 1
        throw new Error(`failed to connect ${SAMPLE_WEBHOOK}`)
      },
    },
  )
  assert.equal(networkResult.ok, false)
  assert.equal(networkCalls, 1)
  assert.ok(!networkResult.reason.includes(SAMPLE_WEBHOOK))
  assert.ok(logger.entries.every((entry) => !entry.msg.includes('12345678-1234')))
})

// ---------------------------------------------------------------- main() 端到端 Mock

test('main skips noop/manage, failed, and non-main workflow_run events', async () => {
  const logger = createSilentLogger()
  const fetchNoop = async (url) => {
    if (url.includes('/jobs')) {
      return jsonResponse({
        jobs: [
          { name: 'route', conclusion: 'success' },
          { name: 'manage-pr', conclusion: 'success' },
          { name: 'release-icons', conclusion: 'skipped' },
          { name: 'release-ui', conclusion: 'skipped' },
        ],
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }

  const noopRes = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 101,
          run_attempt: 1,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'success',
          head_branch: 'main',
          head_sha: 'a'.repeat(40),
        },
      }),
    },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, GITHUB_REPOSITORY: REPO },
      fetchImpl: fetchNoop,
      logger,
    },
  )
  assert.equal(noopRes.skipped, true)

  const failedRes = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 102,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'failure',
          head_branch: 'main',
          head_sha: 'a'.repeat(40),
        },
      }),
    },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, GITHUB_REPOSITORY: REPO },
      fetchImpl: async () => assert.fail('should not fetch for failed run'),
      logger,
    },
  )
  assert.equal(failedRes.skipped, true)

  const branchRes = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 103,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'success',
          head_branch: 'feature/test',
          head_sha: 'a'.repeat(40),
        },
      }),
    },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, GITHUB_REPOSITORY: REPO },
      fetchImpl: async () => assert.fail('should not fetch for non-main run'),
      logger,
    },
  )
  assert.equal(branchRes.skipped, true)
})

test('main sends signed single-package card for workflow_run release', async () => {
  const sha = 'c'.repeat(40)
  const sent = []
  const now = 1735094400000
  const fetchImpl = async (url, init) => {
    if (url === SAMPLE_WEBHOOK) {
      sent.push(JSON.parse(init.body))
      return jsonResponse({ code: 0 })
    }
    if (url.includes('/actions/runs/201/attempts/1/jobs')) {
      return jsonResponse({
        jobs: [
          { name: 'release-icons', conclusion: 'success' },
          { name: 'release-ui', conclusion: 'skipped' },
        ],
      })
    }
    if (url.includes('/contents/.changeset/release-batch.json')) {
      return textResponse(
        JSON.stringify({
          scope: [{ name: '@yakit-libs/yakit-ui-icons', version: '0.3.8' }],
          details: {
            '@yakit-libs/yakit-ui-icons': {
              notes: '### Patch Changes\n\n- 104f28d: 新增 `FileJson2Outlined`。',
            },
          },
        }),
      )
    }
    if (url.includes('/releases/tags/')) {
      return jsonResponse({
        target_commitish: sha,
        assets: [
          {
            name: 'storybook-ui-0.3.0-icons-0.3.8.zip',
            browser_download_url: `https://github.com/${REPO}/releases/download/tag/storybook-ui-0.3.0-icons-0.3.8.zip`,
          },
        ],
      })
    }
    if (url.startsWith('https://registry-direct.npmmirror.com/')) {
      return jsonResponse({ name: '@yakit-libs/yakit-ui-icons', version: '0.3.8' })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 201,
          run_attempt: 1,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'success',
          head_branch: 'main',
          head_sha: sha,
        },
      }),
    },
    {
      env: {
        RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK,
        RELEASE_NOTIFY_SECRET: 'top-secret',
        RELEASE_NOTIFY_KEYWORD: '发布通知',
        GITHUB_REPOSITORY: REPO,
      },
      fetchImpl,
      now,
      logger: createSilentLogger(),
    },
  )

  assert.equal(res.ok, true)
  assert.equal(sent.length, 1)
  const payload = sent[0]
  assert.equal(payload.msg_type, 'interactive')
  assert.equal(payload.timestamp, String(Math.floor(now / 1000)))
  assert.equal(payload.sign, buildSign('top-secret', Math.floor(now / 1000)))
  assert.equal(payload.card.header.title.content, '发布通知 组件库发版完成 · Icons v0.3.8')
  assert.equal(payload.card.body.elements.length, 5)
  assert.equal(payload.card.body.elements[2].content, '**淘宝源**：<font color="green">更新成功</font>')
})

test('main sends one merged card for dual-package release', async () => {
  const sha = 'd'.repeat(40)
  const sent = []
  const fetchImpl = async (url, init) => {
    if (url === SAMPLE_WEBHOOK) {
      sent.push(JSON.parse(init.body))
      return jsonResponse({ code: 0 })
    }
    if (url.includes('/actions/runs/202/attempts/1/jobs')) {
      return jsonResponse({
        jobs: [
          { name: 'release-icons', conclusion: 'success' },
          { name: 'release-ui', conclusion: 'success' },
        ],
      })
    }
    if (url.includes('/contents/.changeset/release-batch.json')) {
      return textResponse(
        JSON.stringify({
          scope: [
            { name: '@yakit-libs/yakit-ui-icons', version: '0.3.9' },
            { name: '@yakit-libs/yakit-ui', version: '0.4.0' },
          ],
          details: {
            '@yakit-libs/yakit-ui-icons': { notes: '### Patch Changes\n\n- 1111111: 更新图标' },
            '@yakit-libs/yakit-ui': { notes: '### Minor Changes\n\n- 2222222: 新增 Modal' },
          },
        }),
      )
    }
    if (url.includes('/releases/tags/')) {
      return jsonResponse({
        target_commitish: sha,
        assets: [
          {
            name: 'storybook-ui-0.4.0-icons-0.3.9.zip',
            browser_download_url: `https://github.com/${REPO}/releases/download/tag/storybook-ui-0.4.0-icons-0.3.9.zip`,
          },
        ],
      })
    }
    if (url.startsWith('https://registry-direct.npmmirror.com/%40yakit-libs%2Fyakit-ui-icons/0.3.9')) {
      return jsonResponse({ name: '@yakit-libs/yakit-ui-icons', version: '0.3.9' })
    }
    if (url.startsWith('https://registry-direct.npmmirror.com/%40yakit-libs%2Fyakit-ui/0.4.0')) {
      return new Response(null, { status: 404 })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 202,
          run_attempt: 1,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'success',
          head_branch: 'main',
          head_sha: sha,
        },
      }),
    },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, GITHUB_REPOSITORY: REPO },
      fetchImpl,
      logger: createSilentLogger(),
    },
  )

  assert.equal(res.ok, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].card.header.title.content, '组件库发版完成 · Icons v0.3.9 + UI v0.4.0')
  assert.match(
    sent[0].card.body.elements[1].content,
    /@yakit-libs\/yakit-ui-icons@0\.3\.9 @yakit-libs\/yakit-ui@0\.4\.0/,
  )
  assert.equal(
    sent[0].card.body.elements[2].content,
    '**淘宝源**：Icons <font color="green">更新成功</font>；UI <font color="orange">更新失败，建议手动更新一下</font>（[UI 同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui)）',
  )
})

test('main falls back to package.json and target_commitish/CHANGELOG during restore runs', async () => {
  const headSha = 'e'.repeat(40)
  const targetSha = 'f'.repeat(40)
  const sent = []
  const fetchImpl = async (url, init) => {
    if (url === SAMPLE_WEBHOOK) {
      sent.push(JSON.parse(init.body))
      return jsonResponse({ code: 0 })
    }
    if (url.includes('/actions/runs/301/attempts/1/jobs')) {
      return jsonResponse({
        jobs: [
          { name: 'release-icons', conclusion: 'skipped' },
          { name: 'release-ui', conclusion: 'success' },
        ],
      })
    }
    if (url.includes(`/contents/.changeset/release-batch.json?ref=${headSha}`)) {
      return textResponse(
        JSON.stringify({
          scope: [{ name: '@yakit-libs/yakit-ui-icons', version: '0.3.8' }],
          details: {},
        }),
      )
    }
    if (url.includes(`/contents/packages/yakit-ui/package.json?ref=${headSha}`)) {
      return textResponse(JSON.stringify({ name: '@yakit-libs/yakit-ui', version: '0.3.0' }))
    }
    if (url.includes('/releases/tags/')) {
      return jsonResponse({
        target_commitish: targetSha,
        assets: [
          {
            name: 'storybook-ui-0.3.0-icons-0.3.6.zip',
            browser_download_url: `https://github.com/${REPO}/releases/download/tag/storybook-ui-0.3.0-icons-0.3.6.zip`,
          },
        ],
      })
    }
    if (url.includes(`/contents/.changeset/release-batch.json?ref=${targetSha}`)) {
      return new Response(null, { status: 404 })
    }
    if (url.includes(`/contents/packages/yakit-ui/CHANGELOG.md?ref=${targetSha}`)) {
      return textResponse('# @yakit-libs/yakit-ui\n\n## 0.3.0\n\n### Minor Changes\n\n- 12dfa14: 新增表单组件。\n')
    }
    if (url.startsWith('https://registry-direct.npmmirror.com/')) {
      throw new Error('npmmirror unreachable')
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await main(
    {
      eventJson: JSON.stringify({
        repository: { full_name: REPO },
        workflow_run: {
          id: 301,
          run_attempt: 1,
          name: 'Publish Yakit UI packages',
          path: '.github/workflows/publish.yml',
          conclusion: 'success',
          head_branch: 'main',
          head_sha: headSha,
        },
      }),
    },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, GITHUB_REPOSITORY: REPO },
      fetchImpl,
      logger: createSilentLogger(),
    },
  )

  assert.equal(res.ok, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].card.header.title.content, '组件库发版完成 · UI v0.3.0')
  assert.equal(
    sent[0].card.body.elements[2].content,
    '**淘宝源**：<font color="orange">更新失败，建议手动更新一下</font>（[前往同步](https://npmmirror.com/sync/@yakit-libs/yakit-ui)）',
  )
  assert.equal(sent[0].card.body.elements[3].content, '**本次变更**：\n- 新增表单组件。')
})

test('main supports probe mode and dry-run skips HTTP POST', async () => {
  const printed = []
  let fetchCalled = false
  const dryRes = await main(
    { probe: true, dryRun: true },
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, RELEASE_NOTIFY_SECRET: 's1' },
      fetchImpl: async () => {
        fetchCalled = true
        return jsonResponse({ code: 0 })
      },
      print: (out) => printed.push(out),
      logger: createSilentLogger(),
    },
  )
  assert.equal(dryRes.ok, true)
  assert.equal(dryRes.dryRun, true)
  assert.equal(fetchCalled, false)
  assert.match(printed[0], /连通性测试/)

  const sent = []
  const liveRes = await main(
    {},
    {
      env: { RELEASE_NOTIFY_WEBHOOK_URL: SAMPLE_WEBHOOK, RELEASE_NOTIFY_MODE: 'probe' },
      fetchImpl: async (_url, init) => {
        sent.push(JSON.parse(init.body))
        return jsonResponse({ code: 0 })
      },
      logger: createSilentLogger(),
    },
  )
  assert.equal(liveRes.ok, true)
  assert.equal(liveRes.probe, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].msg_type, 'text')
})
