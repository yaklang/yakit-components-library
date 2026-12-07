# @yakit-libs/yakit-ui

## 0.3.0

### Minor Changes

- 12dfa14: 新增 `Dropdown`、`Dropdown.Button` 和 `YakitDropdownMenu`。下拉菜单支持悬浮、点击和右键触发，可用 `open` 控制开关，也可使用带独立主按钮的分体按钮。

  菜单支持选中项、状态色、分组、分隔线和一级子菜单。子菜单靠近窗口边缘时会调整展开方向。可以用方向键、Home 和 End 移动焦点，按 Escape 关闭并将焦点还给触发元素。自定义弹层可使用 `popupRender`，已有的 `dropdownRender` 写法仍可使用。保留 `yakit-dropdown` 和 `ant-dropdown` 样式类前缀。

- 12dfa14: **升级时需要修改图标导入。** UI 包移除了根入口的公共图标组件、图标类型、注册表以及 `/icons` 子入口。业务代码使用公共图标时，请直接安装 `@yakit-libs/yakit-ui-icons`。例如，原来从 `@yakit-libs/yakit-ui/icons/outline` 导入的图标，现在从 `@yakit-libs/yakit-ui-icons/outline` 导入。注册表和图标样式分别从图标包的 `/registry` 和 `/icon.css` 导入。

  另有 32 个 Outline 和 Solid 图标更换了导出名，请同步更新 import 和 JSX。例如，`ArrowsOutlined` 改为 `ArrowsCollapseOutlined`。完整对照见[图标名称迁移表](https://github.com/yaklang/yakit-components-library/blob/main/docs/pending-releases/english-icon-names.md)。

  UI 安装包将 Icons 依赖固定为发版时验证过的具体版本。即使 Icons 后续单独发布新版，安装 UI 0.3.0 时仍会使用这个已验证的版本。

  如果你使用 Icons 0.3.6，它在 npm 上的 README 仍将旧 UI 图标路径列为兼容入口。该说明适用于 UI 0.2.3；升级到 UI 0.3.0 后，请使用上面的独立图标包路径。

- 12dfa14: **升级后请从 GitHub Release 下载离线 Storybook。** UI 的 npm 包移除了内置的静态文档和 `yakit-ui-storybook` 命令。在对应版本的 Release 的 Assets 中下载 Storybook ZIP，解压后进入解压目录，运行 `node serve.mjs --open` 即可打开文档。

  UI 和 Icons 同批发布时，两个 GitHub Release 的 Assets 都提供同一份 Storybook ZIP，可从任意一边直接下载。

- 12dfa14: 支持 React 19，继续支持 React 18。请让 `react` 和 `react-dom` 使用同一主版本，支持范围为 `^18.2.0 || ^19.0.0`。

  UI 包将 `antd ^6.6.7` 声明为运行依赖，供 Select 和 Tree 使用。两个组件公开的参数、ref 和主题类型可独立使用，TypeScript 检查时无需加载其他 antd 组件的声明。修复 Wave 的子元素 ref 和 InputNumber 的定时器引用在 React 19 下的类型兼容问题。

- 12dfa14: 新增表单组件 `Checkbox`、`CheckboxGroup`、`Radio`、`RadioButton`、`YakitRadioButtons`、`Select` 和 `Switch`。默认树、网站树和文件目录树分别通过 `Tree`、`Tree.WebsiteTree` 和 `Tree.DirectoryTree` 使用。

  `Select` 在 `multiple` 和 `tags` 模式下使用默认标签时，可以通过 `classNames.itemContent` 给标签文字添加类名，或通过 `styles.itemContent` 单独设置文字颜色等样式。

  新增 `Tag`、`CheckableTag`、`CheckableTagGroup`、`TagCopy`、`Spin`、`CopyText`、`CollapseText` 和 `Card`，支持标签选择与复制、加载提示、文本复制与折叠及卡片布局。以上组件均可从 `@yakit-libs/yakit-ui` 根入口导入。

  Button 新增 `Button.Group` 组合按钮，加载态支持延迟显示和自定义图标。从 UI 0.2.3 升级时，请把 `type="text1"` 改为 `type="text"`，把 `color="primary"`、`color="success"` 分别改为 `colors="primary"`、`colors="success"`。原先用 `error` 或 `color="error"` 表示危险操作的按钮，改用 `danger` 或 `colors="danger"`。原有的 `color="warning"` 和 `shape="circle"` 已移除，用到这两项的按钮需要自行调整样式。

- 12dfa14: UI 采用独立图标包中的新版图形。Outline 图标的真实描边默认宽度为 1.5 个 SVG 单位，纯填充图形保留填充；Solid 和 Colorful 沿用原稿线宽，Oldicon 沿用手工素材，Loading 使用组件自己的默认线宽。view-grid 图形更新为四个空心单元。

  升级 UI 后使用的这些图形已随独立图标包发布。Icons 0.3.6 已包含消息、搜索、菜单展开与收起、CVE 等 Outline 图标，并更新了 11 个 Outline 图标的圆点细节。圆点跟随图标颜色，调整线宽时保留原有大小。搜索图形、头像及部分 Solid 图形已随设计原稿更新，部分 Colorful 图标跟随主题变量，图标根节点的 `style.color` 可覆盖图标内部的颜色规则。公开导出名及逐版变化见[图标包更新记录](https://github.com/yaklang/yakit-components-library/blob/main/packages/yakit-ui-icons/CHANGELOG.md#036)。

### Patch Changes

- 12dfa14: 使用独立图标包中支持调整线宽的 Outline 图标和 Loading 时，可通过 `svgProps.strokeWidth` 或 `svgProps.style.strokeWidth` 设置真实描边的宽度，包括设为 `0`。该参数只影响描边；如需隐藏包含填充的整个图标，请控制组件渲染或使用 CSS。

## 0.2.3

### Patch Changes

- baf93a2: 从 `yakit-ui` 的声明产物中移除仅供迁移审查使用的 oldicon 源文件，避免兼容图标声明重复进入主 UI 包；旧图标继续由 `@yakit-libs/yakit-ui-icons/oldicon` 提供。

## 0.2.2

### Patch Changes

- e1d43f4: Document the independent icon package as the canonical auto-import source while retaining the component package's icon paths as compatibility entries.
- 36a3fdd: Replace the existing component implementations and styling runtime with Yakit-owned React context, native DOM controls, static CSS, and CSS custom properties. Consumers no longer need `antd` or `@ant-design/cssinjs`.

  This release intentionally narrows public types that previously inherited the full Ant Design API:
  - `Input`, `Input.TextArea`, `Input.Password`, `Input.OTP`, `Input.Search`, and `InputNumber` now expose only the documented Yakit behavior and native attributes represented by their owned types. Remove unsupported Ant Design-only passthrough props.
  - `Input.OTP` keeps boolean password masking; Ant Design's custom string-mask extension is not part of the owned native contract.
  - `Input.Search.enterButton` accepts text, `true`, or one actionable React element. Arrays, fragments, and non-action content are unsupported and fall back to the default search action.
  - Replace `ConfigProvider`'s Ant Design `theme.algorithm` with `theme.mode: 'light' | 'dark'`. Ant Design `prefixCls` and other unowned provider props are removed; Yakit's `yakit-*` class names remain fixed.
  - Use the exported Yakit-owned `InputRef`, `TextAreaRef`, `OTPRef`, and `InputNumberRef` contracts instead of Ant Design ref types.
  - Keep `Input`'s existing six compound members: `TextArea`, `Search`, `Password`, `OTP`, `SearchTrigger`, and `Select`.

  Install with `@yakit-libs/yakit-ui`, `react`, and `react-dom`; remove direct consumer dependencies that existed only to satisfy this package's former Ant Design peer contract.

## 0.2.1

### Minor Changes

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

## 0.1.0

### Minor Changes

- 32a9429: Publish the first public release of the component library with its version-matched offline Storybook, launcher, and MIT license.
