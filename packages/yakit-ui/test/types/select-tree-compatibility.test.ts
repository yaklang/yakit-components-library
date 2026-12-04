import type { TreeProps } from 'antd'
import type { SelectProps as AntSelectProps, RefSelectProps } from 'antd/es/select/index.js'
import type { ComponentToken as SelectToken } from 'antd/es/select/style/index.js'
import type { ComponentToken as TreeToken } from 'antd/es/tree/style/index.js'

import type { SelectProps, SelectRef, SelectSize } from '../../src/components/Select'
import type { YakitTreeProps } from '../../src/components/Tree'
import type { YakitSelectToken } from '../../src/types/token/YakitSelect'
import type { YakitTreeToken } from '../../src/types/token/YakitTree'

type Assert<T extends true> = T
type SameContract<A, B> = [A, B, keyof A] extends [B, A, keyof B] ? (keyof B extends keyof A ? true : false) : false
type Option = { label: string; value: number; slug: string }
type PreviousSelect = Omit<AntSelectProps<number, Option>, 'size'> & { size?: SelectSize }
type ObjectForm<T> = Exclude<NonNullable<T>, (...args: never[]) => unknown>

export type PublicContracts = [
  Assert<SameContract<Omit<SelectProps<number, Option>, 'onOptionDelete' | 'checkbox'>, PreviousSelect>>,
  Assert<SameContract<ObjectForm<SelectProps['classNames']>, ObjectForm<PreviousSelect['classNames']>>>,
  Assert<SameContract<ObjectForm<SelectProps['styles']>, ObjectForm<PreviousSelect['styles']>>>,
  Assert<SameContract<SelectRef, RefSelectProps>>,
  Assert<SameContract<YakitTreeProps, TreeProps>>,
  Assert<SameContract<YakitSelectToken, Partial<SelectToken>>>,
  Assert<SameContract<YakitTreeToken, Partial<TreeToken>>>,
]
