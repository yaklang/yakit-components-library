---
'@yakit-libs/yakit-ui': minor
---

**升级时需要修改图标导入。** UI 包移除了根入口的公共图标组件、图标类型、注册表以及 `/icons` 子入口。业务代码使用公共图标时，请直接安装 `@yakit-libs/yakit-ui-icons`。例如，原来从 `@yakit-libs/yakit-ui/icons/outline` 导入的图标，现在从 `@yakit-libs/yakit-ui-icons/outline` 导入。注册表和图标样式分别从图标包的 `/registry` 和 `/icon.css` 导入。

另有 32 个 Outline 和 Solid 图标更换了导出名，请同步更新 import 和 JSX。例如，`ArrowsOutlined` 改为 `ArrowsCollapseOutlined`。完整对照见[图标名称迁移表](https://github.com/yaklang/yakit-components-library/blob/main/docs/pending-releases/english-icon-names.md)。

如果你使用 Icons 0.3.6，它在 npm 上的 README 仍将旧 UI 图标路径列为兼容入口。该说明适用于 UI 0.2.3；升级到 UI 0.3.0 后，请使用上面的独立图标包路径。
