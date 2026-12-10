import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import {
  createChatApi,
  getUserChatMenuApi,
  getMessagesHistoryApi,
  deleteChatApi,
  updateChatTitleApi,
  type ICreateChatParams,
  type TUpdateChatTitleParams,
} from "@/api/chat";
import type { IMessage, IModel } from "@/types/chat";
import type { ApiError } from "@/api/config";

/**
 * 提取请求失败时的响应体，作为 thunk 的 rejected payload
 * @description 请求层抛出的错误带 response 字段（见 api/config.ts 的 checkStatus），无 response 时为空对象
 */
const getRejectValue = (error: unknown) => ({ ...(error as ApiError)?.response });

// 流式中间态：某会话正在生成的思考与回答内容
export interface IStreamContent {
  reasoning: string;
  answer: string;
  /** 思考总耗时（秒），首个回答片段到达时写入 */
  reasoningTime?: number | string;
  /** 思考开始的时间戳（performance.now()），用于切回时延续思考计时 */
  reasoningStartAt?: number;
  /** 本条流的唯一标识，切换会话时恢复到 currentStreamId，让思考面板按流重新挂载 */
  streamId?: string;
}
// import type { RootState } from "..";

interface IChatStore {
  /** 当前展示会话的消息（镜像，由 chatMessages + currentChatId 派生，切换会话时同步） */
  messages: IMessage[];
  /** 按会话 id 缓存的消息，支持多会话独立保存、切换不丢 */
  chatMessages: Record<string, IMessage[]>;
  model: IModel;
  currentAnswer: string;
  currentReasoning: string;
  isLoading: boolean;
  reasoningTime?: number | string;
  /** 当前显示会话的思考开始时间戳（performance.now()），思考中用于延续计时 */
  reasoningStartAt?: number;
  title: string;
  deepThink: boolean;
  // 每次流式回答的唯一标识，用于重置思考面板的计时与展开状态
  currentStreamId: string;
  // 正在流式回答的会话 id 集合，支持多会话同时后台回答；侧边栏据此显示 loading
  streamingChatIds: number[];
  // 正在拉取历史消息的会话 id 集合（仅首次打开、无缓存的会话），内容区据此显示骨架屏
  historyLoadingChatIds: number[];
  // 正在压缩历史摘要的会话 id 集合，内容区据此显示“正在整理历史对话…”
  summarizingChatIds: number[];
  // 按会话缓存的流式中间态（思考/回答进行中的内容），切走不丢、切回恢复显示
  streamContent: Record<number, IStreamContent>;
}

interface IChatParams {
  content: string;
  chatId: number;
}

// 为消息分配前端唯一 id，用于关联点赞/点踩状态
let messageIdSeq = 0;
const withId = (message: IMessage): IMessage => ({ ...message, id: message.id ?? `msg-${++messageIdSeq}` });

// 新会话的默认欢迎语
const WELCOME_MESSAGE: IMessage = {
  id: "msg-welcome",
  role: "assistant",
  content: "Hi~ 我是`胖虎` 您身边的智能助手，可以为你答疑解惑、精读文档、尽情创作 让胖虎助您轻松工作，多点生活。",
};

const initialState: IChatStore = {
  messages: [WELCOME_MESSAGE],
  chatMessages: {},
  model: "deepseek-v4.1-flash-1017",
  currentAnswer: "", // 当前回答
  currentReasoning: "", // 当前思考
  isLoading: false,
  reasoningTime: undefined, // 思考用时
  reasoningStartAt: undefined, // 思考开始时间戳
  title: "新对话", // 标题
  deepThink: false, // 深度思考开关，默认关闭（方便测试）
  currentStreamId: "", // 当前流式回答标识
  streamingChatIds: [], // 正在流式回答的会话 id 集合
  historyLoadingChatIds: [], // 正在拉取历史消息的会话 id 集合
  summarizingChatIds: [], // 正在压缩历史摘要的会话 id 集合
  streamContent: {}, // 按会话缓存的流式中间态
};

// 创建聊天会话
export const createChat = createAsyncThunk(
  "chat/createChat",
  async (params: IChatParams, { rejectWithValue }) => {
    const body = {
      messages: { role: "user", content: params.content },
      chatId: params.chatId,
    } as ICreateChatParams;
    try {
      const result = await createChatApi(body);
      return result;
    } catch (error) {
      return rejectWithValue(getRejectValue(error));
    }
  }
);

// 获取用户所有聊天信息
export const getUserChatMenu = createAsyncThunk("chat/userChatMenu", async (_, { rejectWithValue }) => {
  try {
    const result = await getUserChatMenuApi();
    return result;
  } catch (error) {
    return rejectWithValue(getRejectValue(error));
  }
});

// 获取对应消息id的聊天记录
export const getMessagesHistory = createAsyncThunk("chat/userChatInfos", async (id: number, { rejectWithValue }) => {
  try {
    const result = await getMessagesHistoryApi(id);
    return result;
  } catch (error) {
    return rejectWithValue(getRejectValue(error));
  }
});

// 删除消息
export const deleteChat = createAsyncThunk("chat/deleteChat", async (id: number, { rejectWithValue }) => {
  try {
    const result = await deleteChatApi(id);
    return result;
  } catch (error) {
    return rejectWithValue(getRejectValue(error));
  }
});

// 更新标题
export const updateChatTitle = createAsyncThunk(
  "chat/updateChatTitle",
  async (body: TUpdateChatTitleParams, { rejectWithValue }) => {
    try {
      const result = await updateChatTitleApi(body);
      return result;
    } catch (error) {
      return rejectWithValue(getRejectValue(error));
    }
  }
);

const chatStore = createSlice({
  name: "chat",
  // * 初始状态数据
  initialState,
  // * 修改数据的同步方法
  reducers: {
    /**
     * 更新指定会话的消息（写入缓存；默认同步当前展示的 messages，传 syncMessages:false 则只写缓存）
     * @param payload.chatId - 会话 id
     * @param payload.type - 操作类型
     * @param payload.data - 数据
     * @param payload.syncMessages - 是否同步当前展示的 messages（后台流写入缓存时传 false，避免覆盖当前会话显示）
     */
    updateMessages(
      state,
      {
        payload,
      }: {
        payload: {
          chatId: number;
          type: "add" | "update" | "remove";
          data: IMessage | IMessage[] | number | string;
          syncMessages?: boolean;
        };
      }
    ) {
      const key = String(payload.chatId);
      // 会话缓存（不存在则初始化）
      if (payload.type === "update") {
        const data = payload.data as IMessage | IMessage[];
        const source = Array.isArray(data) ? data : [data];
        // 重新分配 id 时用展开创建新对象，避免修改后端返回的只读对象（Immer 冻结）
        const list = [WELCOME_MESSAGE, ...source.map(message => ({ ...message, id: `msg-${++messageIdSeq}` }))];
        state.chatMessages[key] = list;
      } else {
        // 新建缓存时带上欢迎语，与 update（服务端历史）结构保持一致，避免消息列表结构前后跳变
        const cache = state.chatMessages[key] || (state.chatMessages[key] = [WELCOME_MESSAGE]);
        if (payload.type === "add") {
          cache.push(withId(payload.data as IMessage));
        } else if (payload.type === "remove") {
          const target = payload.data;
          const index = typeof target === "number" ? target : cache.findIndex(item => item.id === target);
          if (index >= 0 && index < cache.length) cache.splice(index, 1);
        }
      }
      // 默认同步当前展示的消息（后台流写缓存时传 false，不覆盖当前会话显示）
      if (payload.syncMessages !== false) {
        state.messages = [...(state.chatMessages[key] || [])];
      }
    },
    /**
     * 清空指定会话的消息缓存（新对话的乐观气泡迁移到正式 id 后，清掉临时 key "0"）
     * @param payload.syncMessages - 是否同步当前展示的 messages
     */
    clearChatMessages(state, { payload }: { payload: { chatId: number; syncMessages?: boolean } }) {
      delete state.chatMessages[String(payload.chatId)];
      if (payload.syncMessages) state.messages = [WELCOME_MESSAGE];
    },
    /**
     * 切换当前展示的会话（从缓存恢复该会话的消息；若该会话正在流式，则恢复流式中间态）
     */
    setActiveMessages(state, { payload }: { payload: { chatId: number } }) {
      const key = String(payload.chatId);
      // chatId 为 0（新对话）固定显示欢迎语，不复用任何缓存
      state.messages = payload.chatId === 0 ? [WELCOME_MESSAGE] : [...(state.chatMessages[key] || [WELCOME_MESSAGE])];
      // 恢复该会话的流式中间态（思考/回答进行中的内容），切回时不丢思考区和回答
      const stream = state.streamContent[payload.chatId];
      if (stream) {
        state.currentReasoning = stream.reasoning;
        state.currentAnswer = stream.answer;
        state.reasoningTime = stream.reasoningTime ?? 0;
        state.reasoningStartAt = stream.reasoningStartAt;
        state.currentStreamId = stream.streamId ?? "";
      } else {
        state.currentReasoning = "";
        state.currentAnswer = "";
        state.reasoningTime = 0;
        state.reasoningStartAt = undefined;
        state.currentStreamId = "";
      }
      // isLoading 以 streamingChatIds 为准（流刚建立、首个 token 未到前 streamContent 可能还是空的，
      // 但会话已在流式中，需保持 loading 态，保证思考区转圈与发送按钮拦截正确）
      state.isLoading = state.streamingChatIds.includes(payload.chatId);
    },
    /**
     * 更新某会话的流式中间态（无论前台还是后台流都写入，切走不丢）
     */
    updateStreamContent(
      state,
      { payload }: { payload: {
        chatId: number;
        reasoning?: string;
        answer?: string;
        reasoningTime?: number | string;
        reasoningStartAt?: number;
        streamId?: string;
      } }
    ) {
      const prev = state.streamContent[payload.chatId] || { reasoning: "", answer: "" };
      state.streamContent[payload.chatId] = {
        reasoning: payload.reasoning ?? prev.reasoning,
        answer: payload.answer ?? prev.answer,
        reasoningTime: payload.reasoningTime ?? prev.reasoningTime,
        reasoningStartAt: payload.reasoningStartAt ?? prev.reasoningStartAt,
        streamId: payload.streamId ?? prev.streamId,
      };
    },
    /**
     * 清除某会话的流式中间态（流结束时调用）
     */
    clearStreamContent(state, { payload }: { payload: number }) {
      delete state.streamContent[payload];
    },
    updateModel(state, { payload }: { payload: IModel }) {
      state.model = payload;
    },
    setDeepThink(state, { payload }: { payload: boolean }) {
      state.deepThink = payload;
    },
    setCurrentStreamId(state, { payload }: { payload: string }) {
      state.currentStreamId = payload;
    },
    addStreamingChatId(state, { payload }: { payload: number }) {
      if (!state.streamingChatIds.includes(payload)) {
        state.streamingChatIds.push(payload);
      }
    },
    removeStreamingChatId(state, { payload }: { payload: number }) {
      state.streamingChatIds = state.streamingChatIds.filter(id => id !== payload);
    },
    /** 标记某会话开始 / 结束压缩历史摘要 */
    addSummarizingChatId(state, { payload }: { payload: number }) {
      if (!state.summarizingChatIds.includes(payload)) {
        state.summarizingChatIds.push(payload);
      }
    },
    removeSummarizingChatId(state, { payload }: { payload: number }) {
      state.summarizingChatIds = state.summarizingChatIds.filter(id => id !== payload);
    },
    /** 标记某会话的历史消息开始 / 结束拉取 */
    addHistoryLoadingChatId(state, { payload }: { payload: number }) {
      if (!state.historyLoadingChatIds.includes(payload)) {
        state.historyLoadingChatIds.push(payload);
      }
    },
    removeHistoryLoadingChatId(state, { payload }: { payload: number }) {
      state.historyLoadingChatIds = state.historyLoadingChatIds.filter(id => id !== payload);
    },
    updateCurrentMessage(state, { payload }: { payload: { content: string; type: "reasoning" | "answer" } | null }) {
      if (!payload) {
        state.currentAnswer = "";
        state.currentReasoning = "";
        state.reasoningStartAt = undefined;
        return;
      }
      switch (payload.type) {
        case "reasoning":
          state.currentReasoning = payload.content;
          break;
        case "answer":
          state.currentAnswer = payload.content;
          break;
        default:
          break;
      }
    },
    setLoading(state, { payload }: { payload: boolean }) {
      state.isLoading = payload;
    },
    setReasoningTime(state, { payload }: { payload: number | string }) {
      state.reasoningTime = payload;
    },
    setReasoningStartAt(state, { payload }: { payload: number | undefined }) {
      state.reasoningStartAt = payload;
    },
    setTitle(state, { payload }: { payload: string }) {
      state.title = payload;
    },
    // 重置聊天状态（退出登录时清空，避免下一个账号看到残留）
    resetChat(state) {
      state.messages = [WELCOME_MESSAGE];
      state.chatMessages = {};
      state.currentAnswer = "";
      state.currentReasoning = "";
      state.isLoading = false;
      state.reasoningTime = undefined;
      state.reasoningStartAt = undefined;
      state.currentStreamId = "";
      state.streamingChatIds = [];
      state.historyLoadingChatIds = [];
      state.summarizingChatIds = [];
      state.streamContent = {};
    },
  },
});
// * 解构并导出 actions 对象的函数
export const {
  updateMessages,
  clearChatMessages,
  setActiveMessages,
  updateModel,
  updateCurrentMessage,
  setLoading,
  setReasoningTime,
  setReasoningStartAt,
  setTitle,
  setDeepThink,
  setCurrentStreamId,
  addStreamingChatId,
  removeStreamingChatId,
  addSummarizingChatId,
  removeSummarizingChatId,
  addHistoryLoadingChatId,
  removeHistoryLoadingChatId,
  updateStreamContent,
  clearStreamContent,
  resetChat,
} = chatStore.actions;
// * 默认导出 reducer 函数
export default chatStore.reducer;
