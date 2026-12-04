---
'@yakit-libs/yakit-ui': minor
---

支持 React 19，继续支持 React 18。请让 `react` 和 `react-dom` 使用同一主版本，支持范围为 `^18.2.0 || ^19.0.0`。

UI 包将 `antd ^6.6.7` 声明为运行依赖，供 Select 和 Tree 使用。两个组件公开的参数、ref 和主题类型可独立使用，TypeScript 检查时无需加载其他 antd 组件的声明。修复 Wave 的子元素 ref 和 InputNumber 的定时器引用在 React 19 下的类型兼容问题。
