import { ApiOutlined } from "@ant-design/icons";
import { Dropdown, Space } from "antd";
import ModelEnum from "@/enum/model";
import { useAppSelector, useAppDispatch } from "@/store";
import { updateModel } from "@/store/modules/chat";

import type { MenuProps } from "antd";
import type { IModel } from "@/types/chat";

const modelItems: MenuProps["items"] = Object.entries(ModelEnum).map(([_, value]) => ({ label: value, key: value }));
const items: MenuProps["items"] = [
  { label: <span className="font-bold text-[#333]">对话模型</span>, key: "default", disabled: true },
  { type: "divider" },
  ...modelItems,
];

/**
 * 对话模型选择器
 * @description 位于输入框底部工具条左侧：模型切换属于「本次对话的即时参数」，与输入、发送属同一操作域
 */
export const ModelSelect = () => {
  const { model } = useAppSelector(state => state.chat);
  const dispatch = useAppDispatch();

  /**
   * 处理模型切换的点击事件
   * @param param0 点击的菜单项，key 为模型名称
   * @description 当用户选择模型时，dispatch 更新 store 中的当前模型
   */
  const handleModelClick: MenuProps["onClick"] = ({ key }) => {
    dispatch(updateModel(key as IModel));
  };

  return (
    <Dropdown menu={{ items, selectable: true, selectedKeys: [model || ""], onClick: handleModelClick }}>
      <a
        className="cursor-pointer text-14 !text-color-subtitle hover:!text-[#4096ff]"
        onClick={e => e.preventDefault()}
      >
        <Space size={4}>
          <ApiOutlined className="text-14" />
          <span className="text-14">{model}</span>
        </Space>
      </a>
    </Dropdown>
  );
};
