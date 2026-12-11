---
'@yakit-libs/yakit-ui-icons': patch
---

新增 4 个图标：Outline 分类的 `ImageDone02Outlined`、`ImageNotFound01Outlined` 和 `WebFuzzerOutlined`，以及 Solid 分类的 `WebFuzzerSolid`。这些组件可从包根入口或 `@yakit-libs/yakit-ui-icons/outline`、`@yakit-libs/yakit-ui-icons/solid` 导入。

- `ImageDone02Outlined` 和 `ImageNotFound01Outlined` 为 24×24，真实描边默认 1.5，可通过 `svgProps.strokeWidth` 调整线宽。
- `WebFuzzerOutlined` 为 24×24，文档轮廓支持调整线宽，中间的 “WEB” 字母使用固定填充并跟随图标颜色。
- `WebFuzzerSolid` 为 20×20 实心图标，使用固定填充。
