import { useEffect, useRef } from "react";
import { message } from "antd";
import Content from "./components/Content";
import MyInput from "./components/MyInput";
import { useAppDispatch, useAppSelector } from "@/store";
import store from "@/store";
import { EventSourcePolyfill } from "event-source-polyfill";
import {
  createChat,
  updateMessages,
  clearChatMessages,
  setActiveMessages,
  updateCurrentMessage,
  setLoading,
  setReasoningTime,
  setReasoningStartAt,
  setTitle,
  setCurrentStreamId,
  addStreamingChatId,
  removeStreamingChatId,
  addSummarizingChatId,
  removeSummarizingChatId,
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
  // 实时读取当前会话 id（直接从 store 读取，避免 useRef+useEffect 同步的时序漏洞：
  // 切换会话后立即发消息时，ref 可能还没更新，导致流被误判为后台模式不刷新 UI）
  const getCurrentChatId = () => store.getState().user.currentChatId;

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
      dispatch(removeSummarizingChatId(targetId));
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
    // 当前会话的历史消息还在首次加载：此时发送，稍后到达的历史数据会覆盖本地乐观气泡，先拦住并把内容回填输入框
    if (currentChatId && store.getState().chat.historyLoadingChatIds.includes(currentChatId)) {
      MyInputRef.current?.setInputValue(content);
      messageApi.error("历史消息加载中，请稍候");
      return;
    }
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

    try {
      const { data } = await dispatch(createChat({ content, chatId: currentChatId })).unwrap();
      if (!data?.id) throw new Error("创建会话失败");
      // 新对话：把乐观气泡从临时 key "0" 迁移到正式 id，并切换当前会话
      if (optimisticChatId === 0) {
        dispatch(updateMessages({ chatId: data.id, type: "update", data: [{ id: tempId, role: "user", content }] }));
        // 清掉新对话的临时缓存（key "0"），避免下次点「新对话」时带出旧气泡
        dispatch(clearChatMessages({ chatId: 0 }));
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
          syncMessages: getCurrentChatId() === optimisticChatId,
        })
      );
      // 按当前会话重新同步显示状态（isLoading 取决于该会话是否仍在流式，避免误清其它会话的 loading）
      dispatch(setActiveMessages({ chatId: getCurrentChatId() }));
      MyInputRef.current?.setInputValue(content);
      messageApi.error("发送失败，请稍后重试");
    }
  };

  /**
   * 创建聊天流式数据连接
   * @description 使用 EventSource 建立与服务器的流式连接,处理聊天消息的实时接收和状态更新
   * @param {IStreamParams} params - 包含聊天ID和模型参数
   * @remarks
   * - 处理五种消息类型:
   *   - status: 历史摘要压缩等预处理阶段
   *   - reasoning: AI思考过程
   *   - answer: AI回答内容
   *   - complete: 回答完成
   *   - error: 输入超限等可展示错误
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
    // 每次流式回答换一个新的标识，让思考面板重新计时并展开；同时记入按会话缓存，切回时恢复
    const streamId = `${params.chatId}-${Date.now()}`;
    dispatch(updateStreamContent({ chatId: streamChatId, streamId }));
    dispatch(setCurrentStreamId(streamId));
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
      if (getCurrentChatId() === streamChatId) {
        dispatch(setReasoningTime(0));
      }
      console.log("🚀 ~ createChatStream ~ 流式数据开始----->");
    };
    // onmessage
    eventSource.onmessage = function (this, event) {
      const { type, content, role, stage } = JSON.parse(event.data || "{}");
      // 用户已切换到其它会话：本条流转为后台模式，只累积内容不再刷新当前 UI，
      // 但持续把内容写入 streamContent（按会话缓存），切回时恢复显示，避免回答串台/丢失。
      const isBackground = getCurrentChatId() !== streamChatId;

      // 历史摘要压缩阶段：按会话记录，后台压缩时切回也能看到正确提示
      if (type === "status") {
        dispatch(stage === "summarizing" ? addSummarizingChatId(streamChatId) : removeSummarizingChatId(streamChatId));
        return;
      }

      // 思考
      if (type === "reasoning") {
        if (!reasoningStartTime) {
          reasoningStartTime = performance.now(); // 记录思考开始时间
          // 记录思考开始时间戳到按会话缓存，切走再切回时思考计时可延续（不归零）
          dispatch(updateStreamContent({ chatId: streamChatId, reasoningStartAt: reasoningStartTime }));
          if (!isBackground) dispatch(setReasoningStartAt(reasoningStartTime));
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
            reasoningTime: reasoningTimeMs ? (reasoningTimeMs / 1000).toFixed(2) : undefined,
          })
        );
        if (!isBackground) {
          if (reasoningTimeMs) dispatch(setReasoningTime((reasoningTimeMs / 1000).toFixed(2)));
          dispatch(updateCurrentMessage({ content: answerResult, type }));
        }
      }
      // 输入超限等可预期错误：展示后端给出的具体原因，不再统一提示网络异常
      if (type === "error") {
        eventSource.close();
        streamMapRef.current.delete(streamChatId);
        dispatch(removeStreamingChatId(streamChatId));
        dispatch(removeSummarizingChatId(streamChatId));
        dispatch(clearStreamContent(streamChatId));
        if (!isBackground) {
          dispatch(setActiveMessages({ chatId: streamChatId }));
          messageApi.error(content || "消息处理失败，请稍后重试");
        }
        return;
      }
      // 回答完成
      if (type === "complete") {
        eventSource.close();
        streamMapRef.current.delete(streamChatId);
        dispatch(removeStreamingChatId(streamChatId));
        dispatch(removeSummarizingChatId(streamChatId));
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
        // 前台流：按当前会话重新同步显示状态（思考/回答清空、isLoading 变为 false，消息列表已含最终回答）
        dispatch(setActiveMessages({ chatId: streamChatId }));
        console.log("🚀 ~ createChatStream ~ 流式数据结束----->");
      }
    };
    // onerror
    eventSource.onerror = function (this: EventSource, event) {
      console.error("EventSource failed:", event);
      eventSource.close();
      streamMapRef.current.delete(streamChatId);
      dispatch(removeStreamingChatId(streamChatId));
      dispatch(removeSummarizingChatId(streamChatId));
      dispatch(clearStreamContent(streamChatId));
      const isBackground = getCurrentChatId() !== streamChatId;
      if (!isBackground) {
        // 出错中断：清掉进行中的思考/回答，恢复为非 loading（已输出的片段不落库，不保留在界面上）
        dispatch(setActiveMessages({ chatId: streamChatId }));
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
    try {
      await deleteLastAssistantApi(currentChatId);
      // 移除本地最后一条回答
      dispatch(updateMessages({ chatId: currentChatId, type: "remove", data: messages.length - 1 }));
      // 基于当前对话重新生成
      createChatStream({ chatId: currentChatId, model, deepThink });
    } catch (error) {
      console.log("🚀 ~ handleRegenerate ~ error:", error);
      dispatch(setLoading(false));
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
