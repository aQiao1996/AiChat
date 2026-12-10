import { LogoutOutlined } from "@ant-design/icons";
import { Avatar, Dropdown, Space } from "antd";
import { useNavigate } from "react-router-dom";
import { Prism } from "./Prism";
import { ModelSelect } from "./ModelSelect";
import AvatarImage from "@/assets/images/avatar.png";
import { useAppSelector, useAppDispatch } from "@/store";
import { logout } from "@/store/modules/user";
import { updateMessages, setTitle } from "@/store/modules/chat";

import type { MenuProps } from "antd";

const items: MenuProps["items"] = [{ key: "logout", label: <span>退出登录</span>, icon: <LogoutOutlined /> }];

const MyHeader = () => {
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
    <div className="flex items-center justify-between">
      <div className="text-20 font-bold text-gray-800">{title}</div>
      <div className="flex items-center gap-24">
        <ModelSelect />
        <Prism />
        <Dropdown menu={{ items, onClick: handleMenuClick }}>
          <a className="cursor-pointer" onClick={e => e.preventDefault()}>
            <Space>
              <Avatar size="small" src={AvatarImage}>
                胖虎
              </Avatar>
            </Space>
          </a>
        </Dropdown>
      </div>
    </div>
  );
};

export default MyHeader;
