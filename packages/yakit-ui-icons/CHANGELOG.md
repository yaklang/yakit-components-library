# @yakit-libs/yakit-ui-icons

## 0.3.9

### Patch Changes

- 1516ba0: 按最新 Figma 设计稿更新 `DataComparisonOutlined` 线性图标：将右侧轮廓由固定填充改为真实描边，所有线条默认描边宽度均为 1.5 且完整支持通过 `svgProps.strokeWidth` 调整；右侧辅助线条与轮廓的透明度由 `0.5` 调整为 `0.4`。组件名称、画布尺寸（24×24）与公开导入路径不变。

## 0.3.8

### Patch Changes

- 104f28d: 新增 `FileJson2Outlined`、`PrivacyOutlined` 和 `ClockCogOutlined` 三个线性图标，可从包根入口或 `@yakit-libs/yakit-ui-icons/outline` 导入。三个图标的画布均为 24×24，默认描边宽度为 1.5，可通过 `svgProps.strokeWidth` 调整。

## 0.3.7

### Patch Changes

- 251610f: 新增 4 个图标：Outline 分类的 `ImageDone02Outlined`、`ImageNotFound01Outlined` 和 `WebFuzzerOutlined`，以及 Solid 分类的 `WebFuzzerSolid`。这些组件可从包根入口或 `@yakit-libs/yakit-ui-icons/outline`、`@yakit-libs/yakit-ui-icons/solid` 导入。
  - `ImageDone02Outlined` 和 `ImageNotFound01Outlined` 为 24×24，真实描边默认 1.5，可通过 `svgProps.strokeWidth` 调整线宽。
  - `WebFuzzerOutlined` 为 24×24，文档轮廓支持调整线宽，中间的 “WEB” 字母使用固定填充并跟随图标颜色。
  - `WebFuzzerSolid` 为 20×20 实心图标，使用固定填充。

## 0.3.6

### Patch Changes

- fe5d979: - 按最新设计更新 11 个 Outline 图标的圆点细节：`BriefcaseOutlined`、`List1Outlined`、`EmojiHappyOutlined`、`EmojiSadOutlined`、`ClipboardListOutlined`、`ChatAltOutlined`、`DeviceTabletOutlined`、`DeviceMobileOutlined`、`HardDriveDownloadOutlined`、`MessageCircleQuestionOutlined` 和 `MessageCircleWarningOutlined`。同步 19 个实心圆点，并移除 `List1Outlined` 中设计稿已隐藏的旧圆点描边。
  - 新增圆点使用固定填充并跟随图标颜色，其半径不受 `svgProps.strokeWidth` 影响；真实描边仍默认使用 1.5，支持调整线宽。
  - 同步 `CVEOutlined` 的新 Figma 来源节点，保留现有图形、组件名称和公开导入方式，并更新离线图标目录。

## 0.3.5

### Patch Changes

- 3ab0509: 新增 `CVEOutlined` 图标，可从包根入口或 `@yakit-libs/yakit-ui-icons/outline` 导入。文件外框默认线宽为 1.5，支持调整描边宽度，CVE 字母保留填充。

## 0.3.4

### Patch Changes

- 50618a8: - 新增 14 个 Outline 图标。消息图标包括 `MessageCircleOutlined`、`MessageCircleTextOutlined`、`MessageCircleDotOutlined`、`MessageCircleQuestionOutlined`、`MessageCircleWarningOutlined` 和 `MessageCircleXOutlined`；搜索图标包括 `SearchCheckOutlined`、`SearchCodeOutlined`、`SearchSlashOutlined` 和 `SearchXOutlined`。另新增 `FileTextOutlined`、`MemoryLibraryOutlined`、`PortOutlined` 和 `StoreOutlined`。这些组件可从包根入口或 `@yakit-libs/yakit-ui-icons/outline` 导入。
  - 按 Figma 原稿更新 16 个已有 Outline 图标和 1 个 Solid 图标的 SVG。其中 `AtSignOutlined` 的图形缩小，`SearchOutlined`、`ZoomInOutlined` 和 `ZoomOutOutlined` 使用新版放大镜图形，`TableSolid` 的表格轮廓由横向改为纵向。

## 0.3.3

### Patch Changes

- 7b3c5ae: 修复 `BugOutlined` 的 `svgProps.strokeWidth` 不生效的问题。后续从 Figma 同步该图标时也会保留可调描边。
- 7f68007: 让图标根节点的 `style.color` 直接覆盖后代 SVG 上的竞争颜色规则，无需调用方额外传入 `svgProps`。

## 0.3.2

### Patch Changes

- 03d4e88: - 同步 Outline、Solid 和 Colorful 图标的 Figma 原稿，修正图形、填充、透明度和内部引用，保留原稿中的渐变。
  - 按最新设计移除 `UserAvatarColorful` 和 `OfficialAvatarColorful` 的内嵌头像图片；普通用户头像改为浅色圆底，官方头像保留身份徽章。组件名称、尺寸和导入方式不变。
  - 新增 `MenuExpandOutlined` 和 `MenuCollapseOutlined`，分别用于菜单展开和折叠。已有组件导出名、公开导入路径和 Oldicon 深层路径保持不变。
  - 部分 Outline 恢复为原稿的固定填充轮廓，包括 `BugOutlined`、`AddPayloadOutlined`、`CurrencyDollarOutlined`、`TagOutlined`、`QrcodeOutlined`、`ClipboardCheckOutlined`、`SupportOutlined`、`PresentationChartLineOutlined`、`StatusOfflineOutlined`、`RocketOffOutlined`、`SpeechToTextOutlined` 和 `SpeechToText2Outlined`。这些图标不再通过重建描边实现线宽调整。
  - 更新 Solid 图形：`ImportSolid` 按原稿移除黑白蒙版，`PillSolid` 使用主色填充和 50% 透明度。完善 Colorful 主题颜色映射，Memfit 和 IRify 标志中的文字可随对应主题变量变化，并保留原始颜色作为回退值。

  升级时请注意：固定填充图标的 `svgProps.strokeWidth` 和 `svgProps.style.strokeWidth` 不会改变填充轮廓的粗细，传入 `0` 也不会隐藏填充；需要隐藏整个图标时，应控制组件是否渲染或使用 CSS。`RocketLaunchOffOutlined` 和 `DataComparisonOutlined` 中只有真实描边部分响应线宽参数。`StarOffOutlined`、`RocketLaunchOffOutlined` 保留原稿的白色覆盖线，在深色或透明背景上也会显示白色，建议检查相关页面的展示效果。其他 Outline 的真实描边仍默认使用 1.5；Solid、Colorful 和 Oldicon 保留素材原有线宽。

## 0.3.1

### Patch Changes

- 5a0d0d0: - Add 10 Outline icons: `ArrowUpFromDotOutlined`, `ArrowsUpDownOutlined`, `ArrowsTransferUpOutlined`, `ArrowsTransferDownOutlined`, `SwitchCameraOutlined`, `CircleArrowUpOutlined`, `HistoryOutlined`, `AtOutlined`, `HandDepositOutlined` and `TimerOffOutlined`.
  - Add the gradient `AIColorful` icon and six file icons: `AddFileTypeColorful`, `UnknownFileType2Colorful`, `PowerPointFileType2Colorful`, `ExcelFileType2Colorful`, `PdfFileType2Colorful` and `WordFileType2Colorful`. Existing monochrome AI and file icons remain available.
  - Update `ParkLeftSolid`, `ParkRightSolid`, `ParkBelowSolid`, `ParkAboveSolid` and `ImportSolid` to match their Figma designs while preserving their export names and dimensions.
  - Change the secondary artwork in `DataComparisonOutlined` to 50% opacity instead of a calculated lighter color. Its appearance now depends on the background, especially in dark themes.
  - Use Figma-bound theme color variables, with original color fallbacks, for `AiPrimaryMenuColorful`, `PluginStorePrimaryMenuColorful`, `ToolLibrarySecondaryMenuColorful`, `KnowledgeBaseSecondaryMenuColorful`, `SkillLibrarySecondaryMenuColorful` and `MemoryLibrarySecondaryMenuColorful`. Their artwork and dimensions are unchanged; their colors follow the active theme. Their registry `paintMode` changes from `literal` to `mixed`.
  - Limit uniform stroke-width normalization to Outline icons. Solid, Colorful and Oldicon retain their original stroke widths; `svgProps.strokeWidth` remains a native root SVG attribute for these families and does not override fixed widths on inner shapes. Outline and Loading retain their adjustable stroke-width behavior.
  - Add `colorful-icon` to `ColorfulIconCategory`. In the registry, `CommandOutlined` now has the display name `Outline/Command` and source status `current`; `LandPlotOutlined` changes its display name from `Icon/LandPlot` to `Outline/LandPlot`. Consumers with exhaustive category maps or lookups by display name should update them; existing `exportName` identifiers remain unchanged.
  - Make the public icon package independent of UI source while preserving existing public imports, component props, Oldicon deep paths, browser CSS loading and CSS-free Node SSR.
- 5882896: Add React 19 support to the icon package while retaining React 18 compatibility.

  The React peer range now accepts `^18.2.0 || ^19.0.0`.

## 0.2.9

### Patch Changes

- Set built-in icon stroke widths to `1.5`, including Outline, Solid, Colorful, Oldicon and Loading, while preserving presentation overrides.
- Correct legacy `OutlineViewGridIcon` to match the four hollow rounded cells in Figma `Outline/view-grid`.
- Include `ArrowUpToLineOutlined` from main with the uniform `1.5` stroke width.

## 0.2.8

### Patch Changes

- Correct `FloatingSolid`, `ParkLeftSolid`, `ParkRightSolid`, and `ParkBelowSolid` to match the current Figma geometry, inset spacing, and 60% fill opacity.
- Add `ParkAboveSolid` with matching color and size behavior across the root and Solid exports.

## 0.2.7

### Patch Changes

- Add `IntentionOutlined`, `GanttChartOutlined` and `SquareGanttChartOutlined`, including adjustable stroke widths and public exports.
- **Breaking API migration:** rename 32 Outline/Solid exports to the English names in Figma. Previous exports are removed; update imports and JSX using the [migration table](https://github.com/yaklang/yakit-components-library/blob/main/docs/pending-releases/english-icon-names.md).
- Allow distinct icon nodes to share a Figma display name while retaining unique public exports and source identities.

## 0.2.6

### Patch Changes

- Update `SparklesOutlined` and `LightBulbOutlined` to the latest Figma designs.
- Add `HourglassOutlined`, `GitMergeOutlined`, `LoaderPinwheelOutlined`, `FolderArchiveOutlined`, `FileArchiveOutlined` and `Sparkles2Outlined`, with adjustable stroke widths and public exports.

## 0.2.5

### Patch Changes

- Normalize the visual weight of colorful Outline icons while preserving their fills, accents and public names.
- Unify avatar badge outlines and restore the intended badge details at native icon sizes.

## 0.2.4

### Patch Changes

- Unify built-in icon stroke widths to one SVG user unit while preserving public exports and color behavior.
- Support adjustable stroke widths for Outline icons and Loading, and rebuild filled contours in BugOutlined, QrcodeOutlined and other affected icons to correct heavy lines.

## 0.2.3

### Patch Changes

- 4b9c383: 将 oldicon 兼容入口拆分为可摇树的独立图标 ESM，并公开带类型与浏览器样式条件的 `oldicon/<IconName>` named-export 子路径；保留原有 `oldicon` 聚合入口。

## 0.2.2

### Patch Changes

- e1d43f4: Add the isolated `oldicon` compatibility entry for legacy Yakit SVG implementations that cannot be replaced safely by the curated icon families.
- e1d43f4: Publish the icon package independently, document and verify its stable public auto-import paths, preserve single-icon tree shaking across Vite and esbuild consumers, and add exact-tarball size evidence.

## 0.2.1

### Patch Changes

- cc577a0: Add the Figma-audited colorful icon catalog, grouped Storybook documentation, public colorful icon subpath exports, and Ant Design-compatible icon wrapper behavior for both packages.

## 0.2.0

### Minor Changes

- a4e8bae: Correct `NotebookOutlined` to the current Figma source and add the `Notebook2Outlined`, `RotateCcwOutlined`, `FeatherOutlined`, `HardDriveDownloadOutlined`, `RotateCcwSquareOutlined`, `BookMarkedOutlined`, `BookMarked2Outlined`, and `TimerOutlined` exports.
- e74cb65: Breaking: rename every solid icon component from the `Filled` suffix to the `Solid` suffix. Consumers should replace imports such as `HomeFilled` with `HomeSolid`.

  The Storybook icon galleries are also consolidated under the single `Icon` group.

### Patch Changes

- a4e8bae: Use the `@yakit-libs/color@1.4.1` runtime neutral title token as the shared Outline and Solid icon default while preserving prop, style, inheritance, and scoped CSS-variable color overrides.
- a4e8bae: Normalize every explicit Outline and Solid icon stroke width to `1.5` and enforce the policy in icon audits and visual regression gates.

## 0.1.3

### Patch Changes

- 6eb88c1: Add the `@yakit-libs` npm keyword so both packages appear in the organization ecosystem search.

## 0.1.2

### Patch Changes

- c4138a7: Publish the component and React-only icon packages under the `@yakit-libs`
  organization scope.

## 0.1.1

### Patch Changes

- Add lightweight icon subpath exports and publish the React-only `@yakit-libs/yakit-ui-icons` package for consumers that do not install the component runtime.
