import { useEffect, useRef } from "react";
import { message } from "antd";
import Content from "./components/Content";
import MyInput from "./components/MyInput";
import { useAppDispatch, useAppSelector } from "@/store";
import { EventSourcePolyfill } from "event-source-polyfill";
import {
  createChat,
  updateMessages,
  setActiveMessages,
  updateCurrentMessage,
  setLoading,
  setReasoningTime,
  setTitle,
  setCurrentStreamId,
  addStreamingChatId,
  removeStreamingChatId,
  updateStreamContent,
  clearStreamContent,
} from "@/store/modules/chat";
import { setCurrentChatId } from "@/store/modules/user";
import { deleteLastAssistantApi } from "@/api/chat";
import type { IMessage, IModel } from "@/types/chat";

interface IStreamParams {
  model?: IModel;
  chatId: number;
  deepThink: boolean;
}
export interface IMyInputChildMethods {
  setSendBtnState: React.Dispatch<React.SetStateAction<TState>>;
  /** 发送失败时把内容回填到输入框，避免用户白打一遍 */
  setInputValue: (value: string) => void;
}
export type TState = "default" | "loading" | "answering";

const Home = () => {
  const MyInputRef = useRef<IMyInputChildMethods>(null);
  const dispatch = useAppDispatch();
  const [messageApi, contextHolder] = message.useMessage();
  const { model, messages, isLoading, deepThink } = useAppSelector(state => state.chat);
  const { token, currentChatId } = useAppSelector(state => state.user);
  // 按会话 id 维护的流式连接表，支持多个会话同时后台回答、互不干扰
  const streamMapRef = useRef<Map<number, EventSourcePolyfill>>(new Map());
  // 实时跟踪当前会话 id，供流式回调判断归属（闭包里的 currentChatId 会是旧值）
  const currentChatIdRef = useRef(currentChatId);
  useEffect(() => {
    currentChatIdRef.current = currentChatId;
  }, [currentChatId]);

  /**
   * 关闭指定会话的流式连接
   * @param chatId - 会话 id；不传则关闭当前会话的流
   */
  const closeStream = (chatId?: number) => {
    const targetId = chatId ?? currentChatId;
    const es = streamMapRef.current.get(targetId);
    if (es) {
      es.close();
      streamMapRef.current.delete(targetId);
      dispatch(removeStreamingChatId(targetId));
      dispatch(clearStreamContent(targetId));
    }
  };

  /**
   * 发送消息并处理响应
   * @param text - 用户输入的消息内容
   * @description
   * 乐观 UI：点发送立刻上屏用户气泡并进入 loading，不等服务端返回；
   * 创建会话成功后绑定 chatId 并建立流式连接，失败则回滚气泡并回填输入框。
   */
  const sendMessage = async (text: string) => {
    const content = text.trim();
    if (!content || isLoading) return;
    // 关掉当前会话仍在输出的旧流（不影响其他会话的后台流），避免两条流交错
    closeStream();
    const tempId = `local-${Date.now()}`;
    // 乐观上屏时的归属：新对话为 0（createChat 返回后迁移到新 id），已有会话用 currentChatId
    const optimisticChatId = currentChatId || 0;
    // 1) 先上屏 + 立刻进入 loading，界面不再等网络
    dispatch(updateCurrentMessage(null));
    dispatch(setReasoningTime(0));
    dispatch(updateMessages({ chatId: optimisticChatId, type: "add", data: { id: tempId, role: "user", content } }));
    dispatch(setLoading(true));
    MyInputRef.current?.setSendBtnState("loading");

    try {
      const { data } = await dispatch(createChat({ content, chatId: currentChatId })).unwrap();
      if (!data?.id) throw new Error("创建会话失败");
      // 新对话：把乐观气泡从临时 key "0" 迁移到正式 id，并切换当前会话
      if (optimisticChatId === 0) {
        dispatch(updateMessages({ chatId: data.id, type: "update", data: [{ id: tempId, role: "user", content }] }));
      }
      dispatch(setCurrentChatId(data.id));
      if (!currentChatId) dispatch(setTitle(data.title));
      // 2) 绑定成功后开始流式回答（先建立流并标记 streamingChatIds，再同步显示，确保 isLoading 正确）
      createChatStream({ chatId: data.id, model, deepThink });
      // 确保显示切回正确会话（含乐观气泡）：若 createChat 期间用户切走过，setActiveMessages 会把 messages 恢复；
      // 此时 streamingChatIds 已含该会话，isLoading 也会被正确恢复为 true
      dispatch(setActiveMessages({ chatId: data.id }));
    } catch (error) {
      console.log("🚀 ~ sendMessage ~ error:", error);
      // 3) 回滚：移除临时气泡，内容回填输入框
      // syncMessages 仅在用户仍停留在原会话时为 true，避免回滚时覆盖切走后的新会话显示
      dispatch(
        updateMessages({
          chatId: optimisticChatId,
          type: "remove",
          data: tempId,
          syncMessages: currentChatIdRef.current === optimisticChatId,
        })
      );
      dispatch(setLoading(false));
      MyInputRef.current?.setSendBtnState("default");
      MyInputRef.current?.setInputValue(content);
      messageApi.error("发送失败，请稍后重试");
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
    // 记录本条流归属的会话，回调里据此判断用户是否已切换会话
    const streamChatId = params.chatId;
    // 标记当前正在流式回答的会话，供切换会话时判断是否需要覆盖本地状态
    dispatch(addStreamingChatId(streamChatId));
    // 每次流式回答换一个新的标识，让思考面板重新计时并展开
    dispatch(setCurrentStreamId(`${params.chatId}-${Date.now()}`));
    // 默认使用 deepseek-v4.1-flash-1017，用户可在输入框内切换其他百炼模型
    // 未注入 VITE_APP_BASE_URL 时兜底为 /api（否则会得到 "undefined/chat/chatStream"）
    const apiBase = (import.meta.env.VITE_APP_BASE_URL || "/api").replace(/\/$/, "");
    const streamUrl = new URL(`${apiBase}/chat/chatStream`, window.location.origin);
    streamUrl.searchParams.set("chatId", String(params.chatId));
    if (params.model) {
      streamUrl.searchParams.set("model", params.model);
    }
    // 深度思考开关：1 开启、0 关闭（后端默认开启）
    streamUrl.searchParams.set("think", params.deepThink ? "1" : "0");

    const eventSource = new EventSourcePolyfill(streamUrl.toString(), {
      headers: { Authorization: "Bearer " + token },
      // 本地 thinking 模型首个 token 可能要 1~3 分钟，polyfill 默认 45s 无数据即判死并触发 onerror
      heartbeatTimeout: 300000,
    });
    streamMapRef.current.set(streamChatId, eventSource);

    let reasoningResult = ""; // 思考
    let answerResult = ""; // 回答
    let reasoningStartTime = 0; // 思考开始时间（性能高精度计时）
    let reasoningTimeMs = 0; // 思考总耗时（毫秒）

    // onopen
    eventSource.onopen = function (this: EventSource) {
      // 仅当本条流归属当前会话时才重置思考计时，避免后台流污染当前会话的显示
      if (currentChatIdRef.current === streamChatId) {
        dispatch(setReasoningTime(0));
      }
      console.log("🚀 ~ createChatStream ~ 流式数据开始----->");
    };
    // onmessage
    eventSource.onmessage = function (this, event) {
      const { type, content, role } = JSON.parse(event.data || "{}");
      // 用户已切换到其它会话：本条流转为后台模式，只累积内容不再刷新当前 UI，
      // 但持续把内容写入 streamContent（按会话缓存），切回时恢复显示，避免回答串台/丢失。
      const isBackground = currentChatIdRef.current !== streamChatId;
      if (!isBackground) {
        MyInputRef.current?.setSendBtnState("answering");
      }

      // 思考
      if (type === "reasoning") {
        if (!reasoningStartTime) {
          reasoningStartTime = performance.now(); // 记录思考开始时间
        }
        reasoningResult += content;
        dispatch(updateStreamContent({ chatId: streamChatId, reasoning: reasoningResult }));
        if (!isBackground) dispatch(updateCurrentMessage({ content: reasoningResult, type }));
      }
      // 回答
      if (type === "answer") {
        answerResult += content;
        if (reasoningStartTime && !reasoningTimeMs) {
          reasoningTimeMs = performance.now() - reasoningStartTime; // 计算思考耗时
        }
        // 思考耗时写入按会话缓存，切回时恢复；单份的 setReasoningTime 仅前台流写入避免污染
        dispatch(
          updateStreamContent({
            chatId: streamChatId,
            answer: answerResult,
            reasoningTime: reasoningTimeMs ? reasoningTimeMs / 1000 : undefined,
          })
        );
        if (!isBackground) {
          if (reasoningTimeMs) dispatch(setReasoningTime((reasoningTimeMs / 1000).toFixed(2)));
          dispatch(updateCurrentMessage({ content: answerResult, type }));
        }
      }
      // 回答完成
      if (type === "complete") {
        eventSource.close();
        streamMapRef.current.delete(streamChatId);
        dispatch(removeStreamingChatId(streamChatId));
        dispatch(clearStreamContent(streamChatId));
        // 组装最终回答消息（含思考内容与用时）
        const messageItem: IMessage = { content: answerResult, role };
        if (reasoningResult) {
          messageItem.reasoningContent = reasoningResult;
          messageItem.reasoningTime = (reasoningTimeMs / 1000).toFixed(2);
        }
        // 写入归属会话的缓存（缓存按 chatId 隔离，不会串台）。
        // 后台流不刷新当前 UI（当前显示别的会话），传 syncMessages:false 只写缓存。
        dispatch(
          updateMessages({ chatId: streamChatId, type: "add", data: messageItem, syncMessages: !isBackground })
        );
        if (isBackground) return;
        // 前台流：重置当前会话的 UI 状态
        dispatch(setLoading(false));
        dispatch(updateCurrentMessage(null));
        MyInputRef.current?.setSendBtnState("default");
        console.log("🚀 ~ createChatStream ~ 流式数据结束----->");
      }
    };
    // onerror
    eventSource.onerror = function (this: EventSource, event) {
      console.error("EventSource failed:", event);
      eventSource.close();
      streamMapRef.current.delete(streamChatId);
      dispatch(removeStreamingChatId(streamChatId));
      dispatch(clearStreamContent(streamChatId));
      const isBackground = currentChatIdRef.current !== streamChatId;
      if (!isBackground) {
        dispatch(setLoading(false));
        MyInputRef.current?.setSendBtnState("default");
        messageApi.error("网络异常，请稍后再试");
      }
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
    // 关闭当前会话的流式连接并重置状态（closeStream 内部会同步移除 streamingChatIds）
    closeStream();
    dispatch(updateCurrentMessage(null));
    dispatch(setReasoningTime(0));
    dispatch(setLoading(true));
    MyInputRef.current?.setSendBtnState("loading");
    try {
      await deleteLastAssistantApi(currentChatId);
      // 移除本地最后一条回答
      dispatch(updateMessages({ chatId: currentChatId, type: "remove", data: messages.length - 1 }));
      // 基于当前对话重新生成
      createChatStream({ chatId: currentChatId, model, deepThink });
    } catch (error) {
      console.log("🚀 ~ handleRegenerate ~ error:", error);
      dispatch(setLoading(false));
      MyInputRef.current?.setSendBtnState("default");
      messageApi.error("重新生成失败，请稍后再试");
    }
  };

  // 组件卸载时关闭所有流式连接
  useEffect(() => {
    return () => {
      streamMapRef.current.forEach(es => es.close());
      streamMapRef.current.clear();
    };
  }, []);

  // 切换会话时：不打断后台仍在进行的流式回答（让它跑完并落库）。
  // 流式内容（思考/回答）的恢复由 Navbar 的 setActiveMessages 负责（从 streamContent 缓存恢复），
  // 这里只重置输入按钮状态，避免按钮停留在上一个会话的 loading/answering 状态。
  useEffect(() => {
    MyInputRef.current?.setSendBtnState("default");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChatId]);

  return (
    <>
      {contextHolder}
      <div className="h-full flex flex-col p-24">
        <div className="flex-1 overflow-hidden">
          <Content onSend={sendMessage} onRegenerate={handleRegenerate} />
        </div>
        <MyInput ref={MyInputRef} sendMessage={sendMessage} stopAnswer={() => closeStream()} />
      </div>
    </>
  );
};

export default Home;
