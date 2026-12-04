import type { CSSProperties } from 'react'

/** Select 组件可覆盖的主题参数。 */
export interface YakitSelectToken {
  multipleItemBg?: string
  multipleItemBorderColor?: string
  multipleItemHeight?: number
  multipleItemHeightSM?: number
  multipleItemHeightLG?: number
  multipleSelectorBgDisabled?: string
  multipleItemColorDisabled?: string
  multipleItemBorderColorDisabled?: string
  zIndexPopup?: number
  optionSelectedColor?: string
  optionSelectedFontWeight?: CSSProperties['fontWeight']
  optionSelectedBg?: string
  optionActiveBg?: string
  optionPadding?: CSSProperties['padding']
  optionFontSize?: number
  optionLineHeight?: CSSProperties['lineHeight']
  optionHeight?: number
  selectorBg?: string
  clearBg?: string
  singleItemHeightLG?: number
  showArrowPaddingInlineEnd?: number
  hoverBorderColor?: string
  activeBorderColor?: string
  activeOutlineColor?: string
}
