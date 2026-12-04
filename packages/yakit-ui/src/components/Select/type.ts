import type {
  BaseSelectRef,
  DefaultOptionType,
  SearchConfig,
  SelectProps as BaseSelectProps,
} from '@rc-component/select'
import type { CSSProperties, ReactElement, ReactNode } from 'react'

export type SelectSize = 'small' | 'medium' | 'large'
export type SelectRef = BaseSelectRef

type SelectPart =
  | 'root'
  | 'prefix'
  | 'suffix'
  | 'input'
  | 'placeholder'
  | 'content'
  | 'item'
  | 'itemContent'
  | 'itemRemove'
  | 'clear'
type SelectParts<T> = Partial<Record<SelectPart, T>> & {
  popup?: Partial<Record<'root' | 'listItem' | 'list', T>>
}

// 样式和类名回调接收底层控件的 props，其中 size 仍支持旧值 middle。
type SelectPartsConfig<T> = SelectParts<T> | ((info: { props: SelectControlProps }) => SelectParts<T> | undefined)

interface SelectControlProps<
  ValueType = BaseSelectProps['value'],
  OptionType extends DefaultOptionType = DefaultOptionType,
> extends Omit<
    BaseSelectProps<ValueType, OptionType>,
    | 'mode'
    | 'styles'
    | 'classNames'
    | 'onPopupVisibleChange'
    | 'popupRender'
    | 'getInputElement'
    | 'getRawInputElement'
    | 'backfill'
    | 'showSearch'
    | 'suffixIcon'
    | 'placement'
  > {
  rootClassName?: string
  suffixIcon?: ReactNode
  loadingIcon?: ReactNode
  size?: SelectSize | 'middle'
  mode?: 'multiple' | 'tags'
  variant?: 'outlined' | 'borderless' | 'filled' | 'underlined'
  placement?: 'bottomLeft' | 'bottomRight' | 'topLeft' | 'topRight'
  status?: '' | 'warning' | 'error' | 'success' | 'validating'
  showSearch?: boolean | (SearchConfig<OptionType> & { searchIcon?: ReactNode })
  classNames?: SelectPartsConfig<string>
  styles?: SelectPartsConfig<CSSProperties>
  popupRender?: (menu: ReactElement) => ReactNode
  onOpenChange?: (open: boolean) => void
  /** @deprecated Use variant. */
  bordered?: boolean
  /** @deprecated Use suffixIcon. */
  showArrow?: boolean
  /** @deprecated Use classNames.popup.root. */
  dropdownClassName?: string
  /** @deprecated Use styles.popup.root. */
  dropdownStyle?: CSSProperties
  /** @deprecated Use popupRender. */
  dropdownRender?: (menu: ReactElement) => ReactNode
  /** @deprecated Use onOpenChange. */
  onDropdownVisibleChange?: (open: boolean) => void
  /** @deprecated Use popupMatchSelectWidth. */
  dropdownMatchSelectWidth?: boolean | number
}

export interface SelectProps<ValueType = unknown, OptionType extends DefaultOptionType = DefaultOptionType>
  extends SelectControlProps<ValueType, OptionType> {
  /**
   * 选择框尺寸。不传且没有 ConfigProvider 尺寸时为 `medium`。
   * @default medium
   */
  size?: SelectSize
  /**
   * 下拉项改用左侧勾选框，并去掉右侧对勾。
   * 只在 `mode` 为 `multiple` 或 `tags` 时生效，不传 `mode` 时忽略。
   * 勾选框使用组件库的 Checkbox，只展示状态，点击仍由选项处理。
   * @default false
   */
  checkbox?: boolean
  /**
   * 传入后，未选中且未禁用的下拉项在悬浮或键盘高亮时出现垃圾桶。
   * 点击，或在该项高亮且搜索框为空时按 Delete，只回调这一项，不改选中值，也不改 `options`。
   * 删除控件使用组件库的 Button，只放图标，选项文案仍在旁边。
   */
  onOptionDelete?: (option: OptionType) => void
}
