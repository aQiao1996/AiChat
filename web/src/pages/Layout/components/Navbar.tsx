import { useEffect, useRef, useState } from "react";
import { Avatar, Divider, Dropdown, Input, message, Modal, Tooltip, type MenuProps } from "antd";
import {
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MessageOutlined,
  MoreOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { useAppSelector, useAppDispatch } from "@/store";
import AvatarImage from "@/assets/images/avatar.png";
import {
  updateMessages,
  setTitle,
  getUserChatMenu,
  getMessagesHistory,
  deleteChat,
  updateChatTitle,
} from "@/store/modules/chat";
import { setCurrentChatId } from "@/store/modules/user";
import type { ICreateChatResponse } from "@/api/chat";

const { TextArea, Search } = Input;

interface INavbarProps {
  collapsed: boolean;
  onToggle: () => void;
}

const Navbar = ({ collapsed, onToggle }: INavbarProps) => {
  const dispatch = useAppDispatch();
  const { currentChatId } = useAppSelector(state => state.user);
  const [chatsHistory, setChatsHistory] = useState<ICreateChatResponse[]>([]);
  const [messageApi, contextHolder] = message.useMessage();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [searchValue, setSearchValue] = useState(""); // 搜索历史对话
  const currentChatData = useRef<ICreateChatResponse>(null);

  const items: MenuProps["items"] = [
    { key: "rename", label: <span>重命名</span> },
    { key: "delete", label: <span>删除</span> },
  ];

  // 根据搜索关键字过滤历史对话
  const filteredChats = chatsHistory.filter(item => item.title.toLowerCase().includes(searchValue.trim().toLowerCase()));

  /**
   * 获取用户聊天数据
   * 1. 调用dispatch获取用户聊天信息
   * 2. 将获取的数据设置到chatsHistory状态
   * 3. 根据当前聊天ID获取对应消息
   */
  const getUserChatData = async () => {
    const { data } = await dispatch(getUserChatMenu()).unwrap();
    setChatsHistory(data);
    const { id } = data.find(item => item.id === currentChatId) || {};
    if (!id) return;
    getCurrentChatMessages(id);
  };

  /**
   * 处理新建聊天逻辑
   * - 重置当前聊天ID为0
   * - 设置标题为"新对话"
   * - 清空消息列表
   */
  const handleNewChat = () => {
    dispatch(setCurrentChatId(0));
    dispatch(setTitle("新对话"));
    dispatch(updateMessages({ type: "update", data: [] }));
  };

  /**
   * 处理导航项点击事件
   * @param item - 历史记录项，包含 chatId、title 和 messages 等信息
   * @description 当点击不同聊天记录时，更新当前聊天ID、标题和消息列表
   * 如果点击的是当前已选中的聊天，则不执行任何操作
   */
  const handleItemClick = (item: ICreateChatResponse) => {
    if (item.id === currentChatId) return;
    dispatch(setCurrentChatId(item.id));
    dispatch(setTitle(item.title));
    getCurrentChatMessages(item.id);
  };

  /**
   * 处理菜单项点击事件
   * @param param0 点击的菜单项key值
   * @param id 当前聊天记录的ID
   * @description
   * - 当key为"rename"时执行重命名操作
   *   - 调用dispatch更新聊天标题
   *   - 更新聊天历史状态
   * - 当key为"delete"时删除指定聊天记录
   *   - 更新聊天历史状态，过滤掉被删除的聊天记录
   *   - 更新聊天历史状态
   */
  const handleMenuClick = async (
    { key, domEvent }: { key: string; domEvent: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement> },
    params: ICreateChatResponse
  ) => {
    domEvent.stopPropagation(); // 阻止冒泡
    currentChatData.current = params;
    if (key === "rename") {
      setInputValue(params.title);
      setIsModalOpen(true);
    } else if (key === "delete") {
      await dispatch(deleteChat(params.id)).unwrap();
      if (params.id === currentChatId) handleNewChat();
      messageApi.success("删除成功");
      setChatsHistory(prevChats => prevChats.filter(chat => chat.id !== params.id));
    }
  };

  /**
   * 获取指定聊天ID的历史消息
   * @param id 聊天ID，为0时不执行操作
   * @returns Promise<void> 异步获取并更新消息到store
   */
  const getCurrentChatMessages = async (id: number) => {
    if (id === 0) return;
    const { data } = await dispatch(getMessagesHistory(id)).unwrap();
    if (!data) return;
    dispatch(updateMessages({ type: "update", data: data.messages }));
  };

  /**
   * 处理模态框确认操作，更新聊天标题
   */
  const handleModalOk = async () => {
    if (!inputValue) return;
    if (!currentChatData.current) return;
    await dispatch(updateChatTitle({ id: currentChatData.current.id, title: inputValue })).unwrap();
    currentChatData.current.title = inputValue;
    messageApi.success("更新标题成功");
    setChatsHistory(prevChats =>
      prevChats.map(chat => (chat.id === currentChatData.current?.id ? { ...chat, title: inputValue } : chat))
    );
    setInputValue("");
    setIsModalOpen(false);
  };

  /**
   * 处理模态框取消操作，清空输入并关闭模态框
   */
  const handleModalCancel = () => {
    setInputValue("");
    setIsModalOpen(false);
  };

  useEffect(() => {
    getUserChatData();
  }, [currentChatId]);

  return (
    <>
      {contextHolder}
      <Modal
        title="编辑对话名称"
        closable
        cancelText="取消"
        okText="确定"
        open={isModalOpen}
        onOk={handleModalOk}
        onCancel={handleModalCancel}
      >
        <TextArea rows={4} maxLength={30} value={inputValue} onChange={e => setInputValue(e.target.value)} />
      </Modal>

      <div className="p-24">
        {/*  */}
        <div className="h-100 flex items-center">
          <div className="flex-1">
            <div className="flex items-center">
              <Avatar style={{ verticalAlign: "middle" }} size="large" src={AvatarImage}>
                胖虎
              </Avatar>
              {!collapsed && <span className="ml-8 font-bold text-18">胖虎</span>}
            </div>
          </div>
          {/* 侧栏收起/展开 */}
          <div>
            <Tooltip title={collapsed ? "展开侧栏" : "收起侧栏"}>
              <span className="cursor-pointer text-18 !text-[#333] hover:!text-[#4096ff]" onClick={onToggle}>
                {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              </span>
            </Tooltip>
          </div>
        </div>
        <Divider />
        {/*  */}
        <Tooltip title={collapsed ? "新对话" : ""} placement="right">
          <div
            className="h-40 text-16 border-1 border-[#666] rounded-8 flex items-center justify-center cursor-pointer hover:border-[#4096ff] hover:text-[#4096ff]"
            onClick={handleNewChat}
          >
            {!collapsed && <span>新对话</span>}
            <MessageOutlined className={collapsed ? "" : "ml-8"} />
          </div>
        </Tooltip>
        <Divider />
        {/* 搜索历史对话 */}
        {!collapsed && (
          <>
            <Search
              placeholder="搜索历史对话"
              allowClear
              prefix={<SearchOutlined />}
              value={searchValue}
              onChange={e => setSearchValue(e.target.value)}
              className="mb-8"
            />
            <Divider />
          </>
        )}
        {/*  */}
        <div>
          {filteredChats.map(item => (
            <Tooltip title={collapsed ? item.title : ""} placement="right" key={item.id}>
              <div
                className={`!text-[#333] flex cursor-pointer px-4 py-8 rounded-8 mb-8 hover:bg-[#eeeeee80] ${
                  currentChatId === item.id ? "bg-[#eeeeee80]" : ""
                }`}
                onClick={() => handleItemClick(item)}
              >
                {!collapsed && <span className="text-16 mr-8 flex-1 truncate">{item.title}</span>}
                {!collapsed && (
                  <Dropdown
                    menu={{
                      items,
                      onClick: event => handleMenuClick(event, item),
                    }}
                  >
                    <MoreOutlined />
                  </Dropdown>
                )}
              </div>
            </Tooltip>
          ))}
          {!collapsed && filteredChats.length === 0 && (
            <div className="text-center text-14 text-[#999] py-16">暂无对话</div>
          )}
        </div>
      </div>
    </>
  );
};

export default Navbar;
