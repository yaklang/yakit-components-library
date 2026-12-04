# 发布范围与历史记录核查

这份文档供排查发布检查的维护者使用。准备发布 PR、下载 Storybook 或恢复失败的版本，请看[发版手册](./releasing-yakit-ui.md)。

## CI 怎样判断这次该发哪些包

以单独发布 Icons 为例。发布 PR 的清单只列出 Icons 时，CI 会把新的 Icons 安装包与上次正式发布的 Icons 比较。它也会检查 UI 是否受到影响。若 UI 有待发布的改动，CI 要能证明本次兼容性测试用的是已经发布的 UI 版本；UI 的本地候选包不会因此进入本批发布。

1. **读取已审核的清单。** `build-and-test` 从合并提交读取 `.changeset/release-plan.json`，生成供本次运行使用的 `.release/publish-plan/publish-plan.json`。开发分支尚未消耗 changeset 时，则读取相对比较起点新增或修改的 changeset。
2. **找到各包自己的比较起点。** UI 和 Icons 分别使用本包最近的正式版本 tag。首次独立发布 Icons 时使用的历史起点记录在 `scripts/release/release-impact-baselines.json`，其中固定了版本、Git 提交和源码快照的 SHA-256。
3. **比较实际打包的内容。** `scripts/release/release-impact.mjs` 在隔离工作区构建并解包，比较运行时代码、类型、CSS、公开入口、README 等随包发布的文件。只发 UI 时，候选 UI 在隔离工作区使用本次锁定的 npm Icons 安装包；未发布的 Icons 源码变化会单独记入延期记录。比较时排除本次计划中的版本号变化，以及 Changesets 为对应版本生成的 CHANGELOG 段落。其他文件内容变化仍计入结果。
4. **把实际变化和发布清单对上。** 缺少快照、找不到指定提交，或实际变化与清单不一致且缺少延期依据时，检查返回 `BLOCK`。通过后，`verify-artifacts` 会再核对实际打出的安装包与报告中的目标包。

## 怎样读检查结果

CI 把报告保存在 `.release/impact/release-impact.json`，格式标识为 `yakit-ui-release-impact/v1`。

| 字段 | 含义 |
| --- | --- |
| `declaredSet` | 这次审核通过、准备发布的包。 |
| `observedSet` | 比较发布内容后观察到变化的包；单发 UI 时也包括有待发布源码变化的 Icons。 |
| `impactProbeSet` | 各包的比较记录，包含提交、源码、锁文件、工具链、配置和打包快照的校验值。 |
| `deferredImpact` | 单包发布时，为另一个有改动但本批暂缓的包记录依据，包括它已发布的版本和用于验证的安装包身份。 |

所有变化都随本批发布时，实际变化、声明发布、比较记录涉及的包和最终打包清单应一致。存在延期时，影响报告会保留额外的比较记录。生成验证清单前，`impactProbesForRelease` 核对延期依据，只将目标包的记录交给 `createVerificationManifest`。比较记录标为 `nonPublishable: true`，恢复时也只能发送清单中通过验证的正式安装包。

## 怎样复查一次比较

以下是 `build-and-test` 使用的命令。`RELEASE_SOURCE_SHA` 是发布 PR 的合并提交；发布清单由同一运行的前置步骤生成。

```sh
node scripts/release/release-impact.mjs \
  --publish-plan .release/publish-plan/publish-plan.json \
  --head "$RELEASE_SOURCE_SHA" \
  --from-release-tags --build-isolated \
  --output .release/release-impact.json
```

在开发分支复查时，将 `RELEASE_BASE_REVISION` 设为比较起点，`GITHUB_SHA` 设为待查提交，然后运行以下命令。脚本只读取 changeset。

```sh
node scripts/release/release-impact.mjs \
  --base "$RELEASE_BASE_REVISION" \
  --head "$GITHUB_SHA" \
  --build-isolated \
  --output .release/release-impact.json
```

如果已有解包快照，可以用下面的命令直接比较。起点和待查提交的目录都要包含 `yakit-ui/` 和 `yakit-ui-icons/`。

```sh
node scripts/release/release-impact.mjs \
  --base "$RELEASE_BASE_REVISION" \
  --head "$GITHUB_SHA" \
  --base-snapshot-dir .release/impact/base \
  --head-snapshot-dir .release/impact/head \
  --output .release/release-impact.json
```

## 核查旧工作流的历史记录

仓库保留了旧版推送工作流的切换记录，供追溯历史运行。当前工作流从合并到 `main` 的 PR 启动，日常手动恢复使用发版手册中的 **Run workflow** 入口。下面的脚本用于单独审计旧记录。

- `scripts/release/release-cutover-policy.json` 列出各分支是否已迁移、冻结或退役，以及对应的切换提交、审批记录和文件校验值。
- `scripts/release/collect-release-cutover-evidence.mjs` 分页收集发布运行、仓库产物和当前 `main` 分支记录。它核对归档摘要、产物来源和发布状态；涉及已发布安装包时，还会核对 npm 上的确切版本和完整性。
- `scripts/release/release-cutover-preflight.mjs` 读取两个 JSON 文件：`RELEASE_CUTOVER_EVIDENCE` 指向仓库运行、产物及各项核查结果；`RELEASE_PRODUCER_IDENTITY` 指向来源分支、提交、工作流和审批信息。审计旧恢复操作时还要提供产物标识、格式版本和操作类型。

```sh
RELEASE_CUTOVER_EVIDENCE=.release/cutover-pages.json \
RELEASE_PRODUCER_IDENTITY=.release/producer.json \
node scripts/release/release-cutover-preflight.mjs
```

核查会区分已结束（`closed-terminal`）、可恢复（`recoverable`）和无法确认（`inconclusive`）。分页缺失、记录重复或找不到来源、产物校验值不符、来源提交与审批记录不匹配，或者旧运行不在有效许可范围内，都会阻止通过。排查时应查看具体缺少哪条记录。
