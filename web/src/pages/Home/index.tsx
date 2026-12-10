import { useEffect, useRef, useState } from "react";
import { message } from "antd";
import Content from "./components/Content";
import MyInput from "./components/MyInput";
import { useAppDispatch, useAppSelector } from "@/store";
import { EventSourcePolyfill } from "event-source-polyfill";
import {
  createChat,
  updateMessages,
  updateCurrentMessage,
  setLoading,
  setReasoningTime,
  setTitle,
} from "@/store/modules/chat";
import { setCurrentChatId } from "@/store/modules/user";
import { deleteLastAssistantApi } from "@/api/chat";
import type { IMessage, IModel } from "@/types/chat";

interface IStreamParams {
  model?: IModel;
  chatId: number;
}
export interface IMyInputChildMethods {
  setSendBtnState: React.Dispatch<React.SetStateAction<TState>>;
}
export type TState = "default" | "loading" | "answering";
export type TEventSource = EventSourcePolyfill | undefined;

const Home = () => {
  const MyInputRef = useRef<IMyInputChildMethods>(null);
  const dispatch = useAppDispatch();
  const [messageApi, contextHolder] = message.useMessage();
  const { model, messages } = useAppSelector(state => state.chat);
  const { token, currentChatId } = useAppSelector(state => state.user);
  const [eventSource, setEventSource] = useState<TEventSource>();

  /**
   * 发送消息并处理响应
   * @param message - 用户输入的消息内容
   * @description
   * 1. 发送消息到服务端创建新的对话
   * 2. 更新本地消息列表和对话历史
   * 3. 设置当前对话ID和标题
   * 4. 创建消息流式响应
   * 5. 处理错误情况(登录过期、网络错误等)
   */
  const sendMessage = async (message: string) => {
    dispatch(setLoading(true));
    try {
      const { data } = await dispatch(createChat({ content: message, chatId: currentChatId })).unwrap();
      const chatId = data.id;
      if (!chatId) return;
      dispatch(updateMessages({ type: "add", data: { role: "user", content: message } }));
      dispatch(setCurrentChatId(chatId));
      currentChatId === 0 && dispatch(setTitle(data.title));
      // 创建消息流式响应
      createChatStream({ chatId, model });
    } catch (error) {
      console.log("🚀 ~ sendMessage ~ error:", error);
    } finally {
      dispatch(setLoading(false));
    }
  };

  /**
   * 创建聊天流式数据连接
   * @description 使用 EventSource 建立与服务器的流式连接,处理聊天消息的实时接收和状态更新
   * @param {IStreamParams} params - 包含聊天ID和模型参数
   * @remarks
   * - 处理三种消息类型:
   *   - reasoning: AI思考过程
   *   - answer: AI回答内容
   *   - complete: 回答完成
   * - 记录并计算AI思考时间
   * - 更新UI状态(loading、按钮等)
   * - 保存聊天历史记录
   * - 错误处理
   */
  const createChatStream = (params: IStreamParams) => {
    // 默认使用 deepseek-v4.1-flash-1017，用户可在输入框内切换其他百炼模型
    // 未注入 VITE_APP_BASE_URL 时兜底为 /api（否则会得到 "undefined/chat/chatStream"）
    const apiBase = (import.meta.env.VITE_APP_BASE_URL || "/api").replace(/\/$/, "");
    const streamUrl = new URL(`${apiBase}/chat/chatStream`, window.location.origin);
    streamUrl.searchParams.set("chatId", String(params.chatId));
    if (params.model) {
      streamUrl.searchParams.set("model", params.model);
    }

    const eventSource = new EventSourcePolyfill(streamUrl.toString(), {
      headers: { Authorization: "Bearer " + token },
    });
    setEventSource(eventSource);

    let reasoningResult = ""; // 思考
    let answerResult = ""; // 回答
    let reasoningStartTime = 0; // 思考开始时间（性能高精度计时）
    let reasoningTimeMs = 0; // 思考总耗时（毫秒）

    // onopen
    eventSource.onopen = function (this: EventSource) {
      dispatch(setReasoningTime(0));
      console.log("🚀 ~ createChatStream ~ 流式数据开始----->");
    };
    // onmessage
    eventSource.onmessage = function (this, event) {
      MyInputRef.current?.setSendBtnState("answering");
      const { type, content, role } = JSON.parse(event.data || "{}");

      // 思考
      if (type === "reasoning") {
        if (!reasoningStartTime) {
          reasoningStartTime = performance.now(); // 记录思考开始时间
        }
        reasoningResult += content;
        dispatch(updateCurrentMessage({ content: reasoningResult, type }));
      }
      // 回答
      if (type === "answer") {
        answerResult += content;
        dispatch(updateCurrentMessage({ content: answerResult, type }));
        if (reasoningStartTime && !reasoningTimeMs) {
          reasoningTimeMs = performance.now() - reasoningStartTime; // 计算思考耗时
          dispatch(setReasoningTime((reasoningTimeMs / 1000).toFixed(2)));
        }
      }
      // 回答完成
      if (type === "complete") {
        eventSource.close();
        dispatch(setLoading(false));
        dispatch(updateCurrentMessage(null));
        MyInputRef.current?.setSendBtnState("default");
        // 如果有思考答案
        const messageItem: IMessage = { content: answerResult, role };
        if (reasoningResult) {
          messageItem.reasoningContent = reasoningResult;
          messageItem.reasoningTime = (reasoningTimeMs / 1000).toFixed(2);
        }
        dispatch(updateMessages({ type: "add", data: messageItem }));
        console.log("🚀 ~ createChatStream ~ 流式数据结束----->");
      }
    };
    // onerror
    eventSource.onerror = function (this: EventSource, event) {
      console.error("EventSource failed:", event);
      eventSource.close();
      dispatch(setLoading(false));
      messageApi.error("网络异常，请稍后再试");
    };
  };

  /**
   * 重新生成最后一条回答
   * @description 先删除服务端最后一条助手消息，避免旧回答被带入上下文；成功后移除本地消息并重新发起流式请求
   */
  const handleRegenerate = async () => {
    if (!currentChatId || !messages.length) return;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage.role !== "assistant") return;
    // 关闭上一次的流式连接并重置状态
    eventSource?.close();
    dispatch(setLoading(true));
    MyInputRef.current?.setSendBtnState("loading");
    try {
      await deleteLastAssistantApi(currentChatId);
      // 移除本地最后一条回答
      dispatch(updateMessages({ type: "remove", data: messages.length - 1 }));
      // 基于当前对话重新生成
      createChatStream({ chatId: currentChatId, model });
    } catch (error) {
      console.log("🚀 ~ handleRegenerate ~ error:", error);
      dispatch(setLoading(false));
      MyInputRef.current?.setSendBtnState("default");
      messageApi.error("重新生成失败，请稍后再试");
    }
  };

  useEffect(() => {
    return () => {
      if (eventSource) eventSource.close();
    };
  }, [eventSource]);

  return (
    <>
      {contextHolder}
      <div className="h-full flex flex-col p-24">
        <div className="flex-1 overflow-hidden">
          <Content onSend={sendMessage} onRegenerate={handleRegenerate} />
        </div>
        <MyInput ref={MyInputRef} sendMessage={sendMessage} eventSource={eventSource} />
      </div>
    </>
  );
};

export default Home;
