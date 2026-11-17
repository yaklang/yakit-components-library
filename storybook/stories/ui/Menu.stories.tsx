import type { Meta, StoryObj } from '@storybook/react'
import { Menu, type MenuItemProps } from '@yakit-libs/yakit-ui'
import {
  AiPrimaryMenuColorful,
  BatchPluginExecutionPrimaryMenuColorful,
  CodecSecondaryMenuColorful,
  DataComparisonSecondaryMenuColorful,
  GenericPluginSecondaryMenuColorful,
  MitmPrimaryMenuColorful,
  WebFuzzerSecondaryMenuColorful,
  WebsocketFuzzerSecondaryMenuColorful,
} from '@yakit-libs/yakit-ui-icons'
import '@yakit-libs/yakit-ui-icons/icon.css'
import type { CSSProperties } from 'react'

const BatchIcon = () => <BatchPluginExecutionPrimaryMenuColorful />
const PuzzleIcon = () => <GenericPluginSecondaryMenuColorful />

const storyRow: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  gap: '16px',
  flexWrap: 'wrap',
}

const stateCell: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
}

const stateCaption: CSSProperties = {
  color: '#868c97',
  fontFamily: 'PingFang SC, sans-serif',
  fontSize: 11,
  letterSpacing: '0.5px',
  lineHeight: '14px',
}

const meta: Meta<typeof Menu.Item> = {
  title: 'YakitUi/通用/Menu',
  component: Menu.Item,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    size: {
      description: '菜单项尺寸',
      control: { type: 'select' },
      options: ['large', 'medium'],
      table: { defaultValue: { summary: 'large' } },
    },
    vertical: {
      description: '是否纵向（图标在上）',
      control: 'boolean',
      table: { defaultValue: { summary: 'true' } },
    },
    select: {
      description: '是否展示下拉箭头（可配合 menu/dropdown/overlay）',
      control: 'boolean',
      table: { defaultValue: { summary: 'false' } },
    },
    active: {
      description: '选中态',
      control: 'boolean',
    },
    label: { control: 'text' },
    disabled: { control: 'boolean' },
  },
} satisfies Meta<typeof Menu.Item>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    icon: <BatchIcon />,
    label: '插件批量执行',
    size: 'large',
    vertical: true,
  },
}

export const BasicVariants: Story = {
  name: 'Basic 变体（对照 Figma）',
  render: () => (
    <div style={storyRow}>
      <Menu.Item icon={<BatchIcon />} label="插件批量执行" size="large" vertical />
      <Menu.Item icon={<PuzzleIcon />} label="插件通用图标" size="medium" vertical select />
      <Menu.Item icon={<PuzzleIcon />} label="插件通用图标" size="medium" vertical />
      <Menu.Item icon={<PuzzleIcon />} label="插件通用图标" size="medium" vertical={false} />
      <Menu.Item icon={<PuzzleIcon />} label="插件通用图标" size="medium" vertical={false} select />
      <Menu.Item icon={<PuzzleIcon />} size="medium" vertical={false} aria-label="插件" />
      <Menu.Item icon={<PuzzleIcon />} size="medium" vertical={false} select aria-label="插件" />
    </div>
  ),
}

const Item = (props: MenuItemProps) => <Menu.Item {...props} />

export const Toolbar: Story = {
  name: 'Menu 工具栏示例（含 Fuzzer 共享标题）',
  render: () => (
    <Menu style={{ width: 960, padding: 8, background: '#f8f9fa' }}>
      <Menu.Group>
        <Item icon={<MitmPrimaryMenuColorful />} label="MITM" size="large" itemKey="mitm" />
      </Menu.Group>
      <Menu.Group>
        <Menu.SubGroup label="Fuzzer">
          <Item
            icon={<WebFuzzerSecondaryMenuColorful />}
            size="medium"
            vertical={false}
            aria-label="Web"
            itemKey="fuzzer-web"
          />
          <Item
            icon={<WebsocketFuzzerSecondaryMenuColorful />}
            size="medium"
            vertical={false}
            aria-label="WS"
            itemKey="fuzzer-ws"
          />
        </Menu.SubGroup>
      </Menu.Group>
      <Menu.Group>
        <Item icon={<CodecSecondaryMenuColorful />} label="Codec" size="medium" vertical={false} />
        <Item icon={<DataComparisonSecondaryMenuColorful />} label="数据对比" size="medium" vertical={false} />
      </Menu.Group>
      <Menu.Group divided={false}>
        <Item icon={<AiPrimaryMenuColorful />} label="AI Agent" size="large" active itemKey="ai" />
      </Menu.Group>
    </Menu>
  ),
}

export const SelectWithDropdown: Story = {
  name: 'Select + Dropdown 面板',
  render: () => (
    <Menu.Item
      icon={<PuzzleIcon />}
      label="插件"
      size="medium"
      select
      menu={{
        items: [
          { key: 'a', label: '选项 A' },
          { key: 'b', label: '选项 B' },
        ],
      }}
    />
  ),
}

export const ActiveAndDisabled: Story = {
  name: '选中 / 禁用态',
  render: (args) => (
    <div style={storyRow}>
      <div style={stateCell}>
        <Menu.Item {...args} icon={<PuzzleIcon />} label="插件通用图标" />
        <span style={stateCaption}>默认</span>
      </div>
      <div style={stateCell}>
        <Menu.Item {...args} icon={<PuzzleIcon />} label="插件通用图标" active />
        <span style={stateCaption}>选中</span>
      </div>
      <div style={stateCell}>
        <Menu.Item {...args} icon={<PuzzleIcon />} label="插件通用图标" disabled />
        <span style={stateCaption}>禁用</span>
      </div>
    </div>
  ),
  args: { size: 'medium', vertical: true },
}
