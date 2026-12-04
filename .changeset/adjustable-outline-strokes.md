---
'@yakit-libs/yakit-ui': patch
---

使用独立图标包中支持调整线宽的 Outline 图标和 Loading 时，可通过 `svgProps.strokeWidth` 或 `svgProps.style.strokeWidth` 设置真实描边的宽度，包括设为 `0`。该参数只影响描边；如需隐藏包含填充的整个图标，请控制组件渲染或使用 CSS。
