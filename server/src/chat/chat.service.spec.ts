import { ChatService, trimChatMemoryMessages, type ChatMemoryMessage } from "./chat.service";
import type { Repository } from "typeorm";
import type { Request } from "express";
import type { Chat } from "./entities/chat.entity";
import type { Message } from "./entities/message.entity";
import type { User } from "../user/entities/user.entity";
import type { AIClientConfig, AIService } from "../ai/ai.service";

jest.mock("src/utils/index", () => ({
  getTokenUserInfo: () => ({ id: 1 }),
}));

const createMessage = (role: "user" | "assistant", content: string, id: number) => ({
  id,
  role,
  content: { messages: { role, content } },
});

const createHistory = (turns = 10) => {
  const messages = [];
  for (let index = 0; index <= turns * 2; index += 1) {
    messages.push(createMessage(index % 2 === 0 ? "user" : "assistant", `message-${index}`, index));
  }
  return messages;
};

const createStreamResult = () => ({
  async *[Symbol.asyncIterator]() {
    yield { choices: [{ delta: { content: "answer" }, finish_reason: "stop" }] };
  },
});

const setupService = (options: { messages: ReturnType<typeof createMessage>[]; summary?: string | null }) => {
  const create = jest.fn().mockResolvedValue(createStreamResult());
  const chatConfig = {
    client: { chat: { completions: { create } } },
    provider: "openai_compatible",
    model: "test-model",
    reasoningEffort: "low",
  } as unknown as AIClientConfig;
  const aiService = {
    getChatConfig: jest.fn(() => chatConfig),
    getDefaultChatConfig: jest.fn(() => ({ ...chatConfig, provider: "openai_compatible" })),
    getDialogueSummary: jest.fn().mockResolvedValue("NEW_SUMMARY"),
  };
  const chat = {
    findOne: jest.fn().mockResolvedValue({ id: 1, summary: options.summary ?? null }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const message = {
    find: jest.fn().mockResolvedValue([...options.messages].reverse()),
    save: jest.fn().mockResolvedValue({}),
  };
  const service = new ChatService(
    chat as unknown as Repository<Chat>,
    message as unknown as Repository<Message>,
    {} as Repository<User>,
    aiService as unknown as AIService
  );
  const request = { get: () => "Bearer test-token" } as unknown as Request;

  return { service, chat, message, create, chatConfig, aiService, request };
};

const runStream = async (context: ReturnType<typeof setupService>) => {
  const result = context.service.createChatStream(1, "test-model", false, context.request);
  const events: unknown[] = [];
  await new Promise<void>((resolve, reject) => {
    result.subscribe({
      next: event => events.push(event),
      error: reject,
      complete: resolve,
    });
  });
  return events;
};

const getStatusStages = (events: unknown[]) =>
  events
    .map(event => (event as { data: { type: string; stage?: string } }).data)
    .filter(event => event.type === "status")
    .map(event => event.stage);

describe("短期记忆上下文裁剪", () => {
  it("按预算移除旧消息，但不会移除最新用户消息", () => {
    const messages: ChatMemoryMessage[] = [
      { role: "user", content: "old", tokens: 10 },
      { role: "assistant", content: "old answer", tokens: 10 },
      { role: "user", content: "current", tokens: 10 },
    ];

    const result = trimChatMemoryMessages(messages, 14);

    expect(result.windowMessages).toEqual([messages[2]]);
    expect(result.overflowMessages).toEqual(messages.slice(0, 2));
    expect(result.exceedsBudget).toBe(false);
    expect(result.hasCurrentUser).toBe(true);
  });

  it("当前消息及其后消息已超预算时保留它们并报告超限", () => {
    const messages: ChatMemoryMessage[] = [
      { role: "user", content: "old", tokens: 10 },
      { role: "user", content: "current", tokens: 10 },
      { role: "assistant", content: "partial", tokens: 10 },
    ];

    const result = trimChatMemoryMessages(messages, 14);

    expect(result.windowMessages).toEqual(messages.slice(1));
    expect(result.exceedsBudget).toBe(true);
  });
});

describe("ChatService 短期记忆", () => {
  it("达到二十条时先生成摘要，本轮主请求立即使用新摘要和最近原文", async () => {
    const history = createHistory();
    const context = setupService({ messages: history.slice(-20) });

    const events = await runStream(context);

    expect(getStatusStages(events)).toEqual(["summarizing", "ready"]);
    expect(context.aiService.getDialogueSummary).toHaveBeenCalledTimes(1);
    expect(context.aiService.getDialogueSummary.mock.invocationCallOrder[0]).toBeLessThan(
      context.create.mock.invocationCallOrder[0]
    );
    expect(context.aiService.getDialogueSummary.mock.calls[0][2]).toBe(context.chatConfig);
    expect(context.chat.update).toHaveBeenCalledWith({ id: 1 }, { summary: "NEW_SUMMARY" });

    const request = context.create.mock.calls[0][0];
    expect(request.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining("NEW_SUMMARY") });
    const windowMessages = request.messages.slice(1);
    expect(windowMessages).toHaveLength(5);
    expect(windowMessages[0]).toMatchObject({ role: "user", content: "message-16" });
    expect(windowMessages.at(-1)).toMatchObject({ role: "user", content: "message-20" });
  });

  it("短对话不触发摘要，也不额外调用摘要逻辑", async () => {
    const context = setupService({ messages: createHistory(1) });

    const events = await runStream(context);

    expect(getStatusStages(events)).toEqual([]);
    expect(context.aiService.getDialogueSummary).not.toHaveBeenCalled();
    expect(context.chat.update).not.toHaveBeenCalled();
    expect(context.create).toHaveBeenCalledTimes(1);
    expect(context.create.mock.calls[0][0].messages.some((item: { content: string }) => item.content === "")).toBe(false);
  });

  it("摘要失败时保留旧摘要与最新用户消息，不发送空问题", async () => {
    const history = createHistory();
    const context = setupService({ messages: history.slice(-20), summary: "OLD_SUMMARY" });
    context.aiService.getDialogueSummary.mockRejectedValueOnce(new Error("summary timeout"));

    const events = await runStream(context);

    // 摘要失败也必须发送 ready，避免前端一直显示“正在整理历史对话”
    expect(getStatusStages(events)).toEqual(["summarizing", "ready"]);
    const request = context.create.mock.calls[0][0];
    expect(request.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining("OLD_SUMMARY") });
    expect(request.messages.at(-1)).toMatchObject({ role: "user", content: "message-20" });
    expect(context.chat.update).not.toHaveBeenCalled();
  });

  it("默认模型为本地、当前选择云端时仍使用当前配置生成摘要", async () => {
    const history = createHistory();
    const context = setupService({ messages: history.slice(-20) });
    const currentConfig = {
      ...context.chatConfig,
      provider: "bailian",
      model: "deepseek-v4.1-flash-1017",
    } as unknown as AIClientConfig;
    context.aiService.getChatConfig.mockReturnValue(currentConfig);

    await runStream(context);

    expect(context.aiService.getDefaultChatConfig).not.toHaveBeenCalled();
    expect(context.aiService.getDialogueSummary.mock.calls[0][2]).toBe(currentConfig);
  });

  it("单条消息超过输入预算时返回 SSE 错误，不调用模型也不构造空用户消息", async () => {
    const oversized = createMessage("user", "test ".repeat(12_000), 1);
    const context = setupService({ messages: [oversized] });

    const result = context.service.createChatStream(1, "test-model", false, context.request);
    const events: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      result.subscribe({ next: event => events.push(event), error: reject, complete: resolve });
    });

    expect(context.create).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events).toEqual([
      { data: { type: "error", content: "当前消息过长，请缩短或拆分后再发送。", role: "assistant" } },
    ]);
  });

  it("没有用户消息时返回明确错误，不再补空字符串", async () => {
    const context = setupService({ messages: [createMessage("assistant", "orphan answer", 1)] });

    const result = context.service.createChatStream(1, "test-model", false, context.request);
    const events: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      result.subscribe({ next: event => events.push(event), error: reject, complete: resolve });
    });

    expect(context.create).not.toHaveBeenCalled();
    expect(events).toEqual([
      { data: { type: "error", content: "未找到需要回答的用户消息，请重新发送。", role: "assistant" } },
    ]);
  });
});
