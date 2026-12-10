import { LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import { Avatar, Dropdown, Tooltip } from "antd";
import { useNavigate } from "react-router-dom";
import { Prism } from "./Prism";
import AvatarImage from "@/assets/images/avatar.png";
import { useAppSelector, useAppDispatch } from "@/store";
import { logout } from "@/store/modules/user";
import { updateMessages, setTitle } from "@/store/modules/chat";

import type { MenuProps } from "antd";

const items: MenuProps["items"] = [{ key: "logout", label: <span>退出登录</span>, icon: <LogoutOutlined /> }];

interface IMyHeaderProps {
  collapsed: boolean;
  onToggle: () => void;
}

const MyHeader = ({ collapsed, onToggle }: IMyHeaderProps) => {
  const { title } = useAppSelector(state => state.chat);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();

  /**
   * 处理用户下拉菜单点击事件
   * @description 退出登录时清空 store 中的用户信息，并跳转到登录页
   */
  const handleMenuClick: MenuProps["onClick"] = ({ key }) => {
    if (key === "logout") {
      dispatch(logout());
      // 清空当前聊天内容，避免下一个账号看到残留消息
      dispatch(updateMessages({ type: "update", data: [] }));
      dispatch(setTitle("新对话"));
      navigate("/login");
    }
  };

  return (
    <div className="flex items-center justify-between h-full">
      <div className="flex items-center gap-16">
        {/* 侧栏展开/收起：位于 Header 左上角，收起后位置不变、始终可见 */}
        <Tooltip title={collapsed ? "展开侧栏" : "收起侧栏"}>
          <span
            className="flex items-center justify-center w-32 h-32 rounded-4 cursor-pointer text-18 !text-[#333] hover:!bg-[#eeeeee80] hover:!text-[#4096ff]"
            onClick={onToggle}
          >
            {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          </span>
        </Tooltip>
        <div className="text-20 font-bold text-gray-800">{title}</div>
      </div>
      <div className="flex items-center gap-24">
        <Prism />
        <Dropdown menu={{ items, onClick: handleMenuClick }}>
          <a className="cursor-pointer" onClick={e => e.preventDefault()}>
            <Avatar size="small" src={AvatarImage}>
              胖虎
            </Avatar>
          </a>
        </Dropdown>
      </div>
    </div>
  );
};

export default MyHeader;
