# Changesets

## 添加发布说明 / Add a changeset

如果改动需要随 `@yakit-libs/yakit-ui` 或 `@yakit-libs/yakit-ui-icons` 发布，运行下面的命令，为受影响的包添加发布说明。

For each change that should ship with `@yakit-libs/yakit-ui` or `@yakit-libs/yakit-ui-icons`, run this command to add a changeset for the affected packages.

```sh
pnpm changeset
```

## 添加空发布说明 / Add an empty changeset

如果这次改动不需要发布任何包，可以运行下面的命令添加一份空 changeset。

If this change does not need a package release, you can add an empty changeset with this command.

```sh
pnpm changeset --empty
```

## 审核并发布 / Review and publish

带有有效发布说明的 PR 合入 `main` 后，CI 会创建或更新名为 **Version Packages** 的发布 PR。如果要恢复上次没发出去的版本，CI 会创建恢复 PR，按该包本批所有说明中的最高升级级别计算目标版本。

When a PR with a changeset that calls for a release merges into `main`, CI opens or updates the **Version Packages** PR. When recovering an unpublished version, CI prepares a recovery PR that uses the highest bump requested for that package across the whole batch, relative to its version before the batch.

在发布 PR 或恢复 PR 里核对每个包的版本号和 CHANGELOG。确定可以发版后，合并这张 PR。CI 会从 `main` 发布 PR 中列出的版本，并使用 npm 的 `latest` 标签。

Review each package’s version and changelog in the release or recovery PR. When you are ready to publish, merge that PR. CI publishes the listed versions from `main` with the npm `latest` dist-tag.
