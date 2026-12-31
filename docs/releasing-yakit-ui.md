# Yakit UI 和 Icons 发版手册

组件包 `@yakit-libs/yakit-ui` 和图标包 `@yakit-libs/yakit-ui-icons` 独立管理版本。开发者用 changeset 说明哪个包要升版、升什么级别以及改了什么；维护者在发布 PR 中审核版本和更新日志。

## 日常发版

1. **写发布说明。** 在功能分支运行 `pnpm changeset`，选择受影响的包。两个包同时有改动时，可以分别选择升级级别。用 `pnpm changeset:status` 预览结果。
2. **合并功能 PR。** 主分支收到推送后，发布工作流按提交号查找合入 `main` 的 PR。直接推送且没有对应 PR 时跳过发布。普通 PR 合入后，CI 检查最新 `main` 上所有待处理的 changeset。即使这次只改 README，只要还有包要升版，就创建或更新对应的发布 PR。普通合并、Squash 和 Rebase 都按这条规则处理。若有失败版本，CI 按下文的恢复规则分配 changeset。
3. **审核并合并发布 PR。** 核对每个包的版本、CHANGELOG、相关 PR 和已消耗的 changeset。CI 把包名和版本写入 `.changeset/release-plan.json`。发布时从合并提交读取清单，并核对同一包前一正式版本的远端 tag。
4. **测试、打包、验包。** CI 运行目标包已有的检查，在干净项目安装待发布的 npm 安装包，并构建和验证离线 Storybook。整批验证通过后才发 npm。只发 UI 时，CI 读取一次 npm 上 Icons 的 `latest`，在构建、测试、打包和 Storybook 中使用同一份已校验的安装包。UI 的 npm 依赖写入这次选定的具体版本。
5. **发布并创建 Release。** 双包同发时先发 Icons，成功后再发 UI。Icons 失败会阻止 UI 发包；如果 Icons 成功、UI 失败，Icons 可以先获得自己的 tag、Release 和附件。每个 GitHub Release 的正文只列 PR 编号和标题。CI 按本次实际消耗的 changeset，查找将该说明引入 `main` 的 PR。一个 PR 写了多份说明也只列一次；一份说明给 UI 和 Icons 都指定了升级级别，就在各自发布时分别计入。单独补写说明时会列补说明的 PR。直接提交的说明没有对应 PR，列表中就没有这一项。恢复发布沿用原批次的记录，再加上本次新消耗的说明。对应包的 `publish-*` 本次实际发布成功后，`release-*` 会在末尾以非阻塞步骤自动触发淘宝源（npmmirror）同步并短轮询最多 3 次确认；工作流结束后，飞书发版卡片会实时查询并在「安装命令」与「本次变更」之间展示同步结果。偶发未同步时可在本地手动运行：

   ```sh
   node scripts/release/sync-npmmirror.mjs --package <包名>@<版本>
   ```

`npm publish` 返回退出码 0 即进入 GitHub 收尾流程。发布前已经验证过安装包；发布后如需确认用户能安装新版，由维护者手动验证。只有发布结果不确定时，CI 才向 npm 核对该版本和安装包的完整性。

同一批发布按包取最高升级级别，从该包进入本批前的版本算起。例如 UI 从 `0.2.9` 计划升到 `0.3.0`，发布前再加入 `patch` 或 `minor` 仍是 `0.3.0`，加入 `major` 才变为 `1.0.0`。已经发到 npm 的包，其新增说明进入下一批。

没有待处理的 changeset 时，CI 会比较失败批次的代码和最新 `main`。还有影响该批次的修复，就创建或更新恢复 PR；没有相关差异就结束。修复若已撤销，也不会触发恢复。恢复 PR 只发 UI 时，单独修改 Icons 源码且没有 changeset，不会触发刷新或让这张 PR 过期。恢复批次也要发 Icons 时，Icons 源码改动会触发刷新。

发布 PR 合并后，如果计划已经过期，CI 会跳过构建和发包，按最新 `main` 创建替代 PR。打开本次运行的 **manage-pr** 摘要查看 PR 链接，核对补进的说明和版本后合并即可。

需要手动建 PR 时，打开 **Actions → Publish Yakit UI packages → Run workflow**，选择 `main` 和 **创建或更新发布 PR**。原运行 ID 留空会处理当前待发布的内容；也可以填写过期或失败批次的运行 ID，只处理该批。这个操作只准备 PR，无需验证产物 ID。

## 下载离线 Storybook

打开对应版本的 GitHub Release，在 **Assets** 下载 `storybook-ui-<UI版本>-icons-<图标版本>.zip`。**双包同批发布时，UI 和 Icons 两个 Release 各自都附上同一份 ZIP，从任意一边都能直接下载。** 单包发布时，从该包的 Release 下载。

ZIP 使用验证清单中记录的 UI 和 Icons 安装包生成。验证产物同时保存 ZIP 和它的 SHA-256 校验值。恢复时若复用原产物，就使用原 ZIP；若修复后重新构建了文档，CI 会把同批已成功发布的另一个 Release 也更新为最终 ZIP。

解压后进入解压目录，运行 `node serve.mjs --open`。日常开发可在仓库根目录运行 `pnpm storybook`，需要构建静态预览时运行 `pnpm storybook:build`。

## 失败后从哪里继续

打开 **Actions → Publish Yakit UI packages → 失败的运行 → Summary**，查看包版本、失败阶段、原运行 ID 和尝试次数。原运行地址中 `/actions/runs/` 后的数字就是 `source_run_id`。如果已经生成验证产物，摘要还会列出 `verification_artifact_id` 和下载链接。验证产物保留 30 天。

| 遇到的情况                                      | 维护者怎么做                                                                                                               | CI 从哪里继续                                                                                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 网络临时出错，代码没有变化                      | 在原运行点 **Re-run jobs → Re-run failed jobs**。                                                                          | 沿用原提交和已有产物。若无法确定 npm 有没有收到请求，先核对包名、版本和完整性；结果仍未知时，停止并提示人工核实。         |
| 发布工具有问题，但已验证的安装包仍可用          | 合并工具修复后，点 **Run workflow**，选 `main` 和 **重试发布**，填写原运行 ID。如果 CI 无法唯一确定产物，再填验证产物 ID。 | 用最新工具下载并校验原产物，继续处理原版本。                                                                              |
| 构建、测试工具或包内容需要修复                  | 合并修复 PR，再审核并合并 CI 创建的恢复 PR。只修工具可以不写 changeset。                                                   | 按本批最高升级级别确定目标版本。包的修复说明并入同一段 CHANGELOG，已用的 changeset 被删除；随后重新测试、打包和生成 ZIP。 |
| 构建失败期间，另一个包合入了带 changeset 的功能 | 核对恢复 PR 里的包名、版本和更新说明。                                                                                     | 若整批都还没发到 npm，新包可按自己的升级级别加入。已经发成功的包，其新增说明留给下一版。                                  |
| npm 已成功，tag、Release 或附件未完成           | CI 会先自动重试。仍失败时，重跑失败的任务，或按原运行 ID 手动恢复。                                                        | 补齐原版本的 tag、正文或附件。同一包的前一正式版本缺少 tag 会阻止下一版发包；已有 tag 时，缺少的旧版附件可以单独补齐。    |

UI 0.3.0 的原运行 `47756930493` 在 npm 认证阶段失败，写回拒绝状态时 GitHub 返回 502。修复合入 `main` 后，选择 **重试发布**，原运行 ID 填 `47756930493`，验证产物 ID 填 `16032419494`。工作流核对 #85 的合并提交和原产物。只有原失败状态仍是最新记录、且 npm 明确返回该版本不存在时，才重新发送这份包。

旧版推送工作流的产物也可按原运行 ID 定位。恢复时要能核实来源和 npm 上的包；无法确认时由维护者核查。历史记录的核查方法见[发布范围与历史记录核查](./release-impact-and-cutover.md)。

## 本地演练

使用 Node.js 24 和 pnpm 10.34.5，在仓库根目录运行以下命令。演练会检查发布规则，构建安装包和静态 Storybook，在干净项目中试装，并检查打包内容。

```sh
pnpm install --frozen-lockfile
pnpm release:dry-run
```

单独检查图标时，先安装测试浏览器。`icons:check` 离线检查图标来源、生成结果、功能和类型；需要检查构建产物时再运行最后一条命令。

```sh
pnpm --filter @yakit-libs/yakit-ui-icons exec playwright install chromium
pnpm icons:check
pnpm --filter @yakit-libs/yakit-ui-icons run build
```

## 首次配置仓库和 npm

日常发布沿用已经设置好的 npm 可信发布关系。新增包或重新配置发布权限时，由维护者完成以下操作。仓库与两个公开包均采用 MIT 许可证，发布测试会核对许可证文件。

1. **确认包名和账号。** 当前两个包属于 `@yakit-libs` 组织。旧的 `yakit-ui@0.1.0` 是独立包名。首次创建一个新包前，用 `npm whoami` 确认账号有组织发布权限，用 `npm view <包名> name version --json --registry=https://registry.npmjs.org` 核实名称。若已有同名包，先核实所有权。
2. **配置 GitHub。** 保护 `main`，要求通过 PR 合并和 `CI / quality` 检查；创建 `npm-release` 环境，限制部署来源为 `main` 并设置审核人。机器人开的发布 PR 如出现 **Approve workflows to run**，维护者批准运行后再等待检查通过。保护条件尚未满足时，将仓库变量 `NPM_TRUSTED_PUBLISHING_ENABLED` 保持为 `false` 或不设置。此时 CI 可以完成构建和验包，会在发送 npm 包之前停止。
3. **首次创建新的 npm 包。** 可信发布配置需要包名已存在。对于确认尚未注册的包，从原运行下载 `yakit-ui-verification-<运行ID>-<尝试次数>`，按 `verification-manifest.json` 核对文件名及 SHA-256。用已登录的授权账号发布这份经过 CI 验证的原始安装包；若两个包都是首次发布，先 Icons 后 UI。按 npm 提示交互完成双因素验证。

   ```sh
   # 将路径、包名和版本换成验证清单中这一项的实际值
   npm publish "$VERIFIED_TARBALL" --access public --tag latest --ignore-scripts
   npm view "$PACKAGE_NAME@$PACKAGE_VERSION" version dist.tarball dist.integrity --json
   ```

4. **建立可信发布关系。** 在每个包的 npm 设置中选择 GitHub Actions，仓库填 `yaklang/yakit-components-library`，工作流文件名填 `publish.yml`，环境填 `npm-release`，允许执行 `npm publish`。也可用有该包写权限、已启用双因素验证的账号运行等效命令。[npm 可信发布说明](https://docs.npmjs.com/trusted-publishers/) · [npm trust 命令](https://docs.npmjs.com/cli/v11/commands/npm-trust/)

   ```sh
   for package in @yakit-libs/yakit-ui @yakit-libs/yakit-ui-icons; do
     npx --yes npm@11.19.0 trust github "$package" \
       --file publish.yml \
       --repository yaklang/yakit-components-library \
       --environment npm-release \
       --allow-publish
   done
   ```

5. **启用自动发布。** 确认分支保护、环境审核和 npm 可信发布关系生效后，把 `NPM_TRUSTED_PUBLISHING_ENABLED` 设为 `true`。如首次手动发布的版本还有 GitHub 收尾工作，按原运行 ID 恢复。工作流通过 OIDC 获取短期发布权限；仓库和 GitHub 中无需保存 npm 令牌，双因素验证码仅在本机交互输入。

## 单包发布与延期

本地开发时，UI 通过 `workspace:*` 使用工作区的 Icons。发布的 UI 安装包会写入确切的 Icons 版本：双包同发时取本批 Icons 的版本，只发 UI 时取构建开始时 npm 的 `latest` 对应版本。仅给 Icons 写 changeset 时，项目的 Changesets 补丁允许 Icons 独立升版。升级 Changesets 后应运行独立升版测试，核对这一行为。

如果某个包的变更需要延期，把说明和升级级别保存在 `docs/pending-releases/`。准备发布时再移入 `.changeset/`。CI 会单独记录未入选包的变化，本批只发布审核过的包。具体核对方法见[发布范围与历史记录核查](./release-impact-and-cutover.md)。
