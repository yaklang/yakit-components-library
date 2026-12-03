---
'@yakit-libs/yakit-ui-icons': patch
---

- 按最新设计更新 11 个 Outline 图标的圆点细节：`BriefcaseOutlined`、`List1Outlined`、`EmojiHappyOutlined`、`EmojiSadOutlined`、`ClipboardListOutlined`、`ChatAltOutlined`、`DeviceTabletOutlined`、`DeviceMobileOutlined`、`HardDriveDownloadOutlined`、`MessageCircleQuestionOutlined` 和 `MessageCircleWarningOutlined`。同步 19 个实心圆点，并移除 `List1Outlined` 中设计稿已隐藏的旧圆点描边。
- 新增圆点使用固定填充并跟随图标颜色，其半径不受 `svgProps.strokeWidth` 影响；真实描边仍默认使用 1.5，支持调整线宽。
- 同步 `CVEOutlined` 的新 Figma 来源节点，保留现有图形、组件名称和公开导入方式，并更新离线图标目录。
