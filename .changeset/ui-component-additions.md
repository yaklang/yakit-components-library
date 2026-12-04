---
'@yakit-libs/yakit-ui': minor
---

新增表单组件 `Checkbox`、`CheckboxGroup`、`Radio`、`RadioButton`、`YakitRadioButtons`、`Select` 和 `Switch`。默认树、网站树和文件目录树分别通过 `Tree`、`Tree.WebsiteTree` 和 `Tree.DirectoryTree` 使用。

`Select` 在 `multiple` 和 `tags` 模式下使用默认标签时，可以通过 `classNames.itemContent` 给标签文字添加类名，或通过 `styles.itemContent` 单独设置文字颜色等样式。

新增 `Tag`、`CheckableTag`、`CheckableTagGroup`、`TagCopy`、`Spin`、`CopyText`、`CollapseText` 和 `Card`，支持标签选择与复制、加载提示、文本复制与折叠及卡片布局。以上组件均可从 `@yakit-libs/yakit-ui` 根入口导入。

Button 新增 `Button.Group` 组合按钮，加载态支持延迟显示和自定义图标。从 UI 0.2.3 升级时，请把 `type="text1"` 改为 `type="text"`，把 `color="primary"`、`color="success"` 分别改为 `colors="primary"`、`colors="success"`。原先用 `error` 或 `color="error"` 表示危险操作的按钮，改用 `danger` 或 `colors="danger"`。原有的 `color="warning"` 和 `shape="circle"` 已移除，用到这两项的按钮需要自行调整样式。
