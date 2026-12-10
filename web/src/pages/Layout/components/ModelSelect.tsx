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
      <a className="cursor-pointer text-18 !text-black hover:!text-[#1890ff]" onClick={e => e.preventDefault()}>
        <Space>
          <ApiOutlined />
          <span className="text-14">{model}</span>
        </Space>
      </a>
    </Dropdown>
  );
};
