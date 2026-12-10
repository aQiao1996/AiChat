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

// 流式中间态：某会话正在生成的思考与回答内容
export interface IStreamContent {
  reasoning: string;
  answer: string;
  reasoningTime?: number;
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
  title: string;
  deepThink: boolean;
  // 每次流式回答的唯一标识，用于重置思考面板的计时与展开状态
  currentStreamId: string;
  // 正在流式回答的会话 id 集合，支持多会话同时后台回答；侧边栏据此显示 loading
  streamingChatIds: number[];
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
  title: "新对话", // 标题
  deepThink: true, // 深度思考开关，默认开启
  currentStreamId: "", // 当前流式回答标识
  streamingChatIds: [], // 正在流式回答的会话 id 集合
  streamContent: {}, // 按会话缓存的流式中间态
};

// 创建聊天会话
export const createChat = createAsyncThunk(
  "chat/createChat",
  async (params: IChatParams, { rejectWithValue, getState }) => {
    // const { user } = getState() as RootState;
    // const token = user.token;
    const body = {
      messages: { role: "user", content: params.content },
      chatId: params.chatId,
    } as ICreateChatParams;
    try {
      const result = await createChatApi(body);
      return result;
    } catch (error) {
      return rejectWithValue({ ...(error as any)?.response });
    }
  }
);

// 获取用户所有聊天信息
export const getUserChatMenu = createAsyncThunk("chat/userChatMenu", async (_, { rejectWithValue }) => {
  try {
    const result = await getUserChatMenuApi();
    return result;
  } catch (error) {
    return rejectWithValue({ ...(error as any)?.response });
  }
});

// 获取对应消息id的聊天记录
export const getMessagesHistory = createAsyncThunk("chat/userChatInfos", async (id: number, { rejectWithValue }) => {
  try {
    const result = await getMessagesHistoryApi(id);
    return result;
  } catch (error) {
    return rejectWithValue({ ...(error as any)?.response });
  }
});

// 删除消息
export const deleteChat = createAsyncThunk("chat/deleteChat", async (id: number, { rejectWithValue }) => {
  try {
    const result = await deleteChatApi(id);
    return result;
  } catch (error) {
    return rejectWithValue({ ...(error as any)?.response });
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
      return rejectWithValue({ ...(error as any)?.response });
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
        const cache = state.chatMessages[key] || (state.chatMessages[key] = []);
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
     * 切换当前展示的会话（从缓存恢复该会话的消息；若该会话正在流式，则恢复流式中间态）
     */
    setActiveMessages(state, { payload }: { payload: { chatId: number } }) {
      const key = String(payload.chatId);
      state.messages = [...(state.chatMessages[key] || [WELCOME_MESSAGE])];
      // 恢复该会话的流式中间态（思考/回答进行中的内容），切回时不丢思考区和回答
      const stream = state.streamContent[payload.chatId];
      if (stream) {
        state.currentReasoning = stream.reasoning;
        state.currentAnswer = stream.answer;
        if (stream.reasoningTime !== undefined) state.reasoningTime = stream.reasoningTime;
      } else {
        state.currentReasoning = "";
        state.currentAnswer = "";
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
      { payload }: { payload: { chatId: number; reasoning?: string; answer?: string; reasoningTime?: number } }
    ) {
      const prev = state.streamContent[payload.chatId] || { reasoning: "", answer: "" };
      state.streamContent[payload.chatId] = {
        reasoning: payload.reasoning ?? prev.reasoning,
        answer: payload.answer ?? prev.answer,
        reasoningTime: payload.reasoningTime ?? prev.reasoningTime,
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
    updateCurrentMessage(state, { payload }: { payload: { content: string; type: "reasoning" | "answer" } | null }) {
      if (!payload) {
        state.currentAnswer = "";
        state.currentReasoning = "";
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
      state.currentStreamId = "";
      state.streamingChatIds = [];
      state.streamContent = {};
    },
  },
});
// * 解构并导出 actions 对象的函数
export const {
  updateMessages,
  setActiveMessages,
  updateModel,
  updateCurrentMessage,
  setLoading,
  setReasoningTime,
  setTitle,
  setDeepThink,
  setCurrentStreamId,
  addStreamingChatId,
  removeStreamingChatId,
  updateStreamContent,
  clearStreamContent,
  resetChat,
} = chatStore.actions;
// * 默认导出 reducer 函数
export default chatStore.reducer;
