---
'@yakit-libs/yakit-ui': minor
---

UI 采用独立图标包中的新版图形。Outline 图标的真实描边默认宽度为 1.5 个 SVG 单位，纯填充图形保留填充；Solid 和 Colorful 沿用原稿线宽，Oldicon 沿用手工素材，Loading 使用组件自己的默认线宽。view-grid 图形更新为四个空心单元。

升级 UI 后使用的这些图形已随独立图标包发布。Icons 0.3.6 已包含消息、搜索、菜单展开与收起、CVE 等 Outline 图标，并更新了 11 个 Outline 图标的圆点细节。圆点跟随图标颜色，调整线宽时保留原有大小。搜索图形、头像及部分 Solid 图形已随设计原稿更新，部分 Colorful 图标跟随主题变量，图标根节点的 `style.color` 可覆盖图标内部的颜色规则。公开导出名及逐版变化见[图标包更新记录](https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#036)。
