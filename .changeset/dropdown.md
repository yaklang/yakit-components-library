---
'@yakit-libs/yakit-ui': minor
---

新增 `Dropdown`、`Dropdown.Button` 和 `YakitDropdownMenu`。下拉菜单支持悬浮、点击和右键触发，可用 `open` 控制开关，也可使用带独立主按钮的分体按钮。

菜单支持选中项、状态色、分组、分隔线和一级子菜单。子菜单靠近窗口边缘时会调整展开方向。可以用方向键、Home 和 End 移动焦点，按 Escape 关闭并将焦点还给触发元素。自定义弹层可使用 `popupRender`，已有的 `dropdownRender` 写法仍可使用。保留 `yakit-dropdown` 和 `ant-dropdown` 样式类前缀。
