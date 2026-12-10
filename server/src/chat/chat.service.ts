import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import OpenAI from "openai";
import { Subject, Observable } from "rxjs";
import { get_encoding } from "tiktoken";
import { getTokenUserInfo } from "src/utils/index";
import { Chat } from "./entities/chat.entity";
import { Message } from "./entities/message.entity";
import { User } from "src/user/entities/user.entity";
import type { Repository } from "typeorm";
import type { Request } from "express";
import type { CreateChatDto, ChatMessageDto } from "./dto/create-chat.dto";
import { AIService, type ChatModel, type AIClientConfig } from "src/ai/ai.service";

// 扩展 Delta 类型定义
interface Delta {
  content?: string;
  role?: string;
  reasoning_content?: string;
  // Ollama 等 OpenAI 兼容实现会把思考内容放在 reasoning 字段
  reasoning?: string;
}

// 滑动窗口最大保留的消息条数（超出部分进入摘要层，而非直接丢弃）
const MAX_WINDOW_MESSAGES = 20;

// 触发摘要压缩时，窗口内仍保留的最近消息条数（其余较早消息一并转入摘要）
const SUMMARY_KEEP_RECENT = 6;

// 摘要本身也占用上下文，除字符上限外再限制 token，确保压缩后的输入预算可控
const SUMMARY_MAX_TOKENS = 512;

// 每条消息除正文外还有角色、结构等开销，按固定 token 预留
const MESSAGE_TOKEN_OVERHEAD = 4;

const SUMMARY_CONTEXT_PREFIX =
  "以下是本次对话更早内容的摘要（压缩记忆），请结合它理解上下文，但回答时优先以最近对话为准：\n";
const CHAT_INPUT_TOO_LONG_MESSAGE = "当前消息过长，请缩短或拆分后再发送。";
const CHAT_INPUT_MISSING_MESSAGE = "未找到需要回答的用户消息，请重新发送。";

export interface ChatMemoryMessage {
  role: "user" | "assistant";
  content: string;
  tokens: number;
}

export interface ChatStreamEvent {
  type: "reasoning" | "answer" | "complete" | "error" | "status";
  /** status：summarizing 表示正在压缩历史摘要，ready 表示预处理结束 */
  stage?: "summarizing" | "ready";
  content?: string;
  role: "user" | "assistant";
}

/**
 * 生成注入模型上下文的摘要 system 消息
 */
export function buildChatSummaryMessage(summary?: string | null): { role: "system"; content: string } | null {
  return summary ? { role: "system", content: `${SUMMARY_CONTEXT_PREFIX}${summary}` } : null;
}

/**
 * 按 token 预算从最旧端裁剪消息，最新用户消息及其后的消息不可裁剪
 * @returns 原始窗口、按时间正序的溢出消息，以及是否仍超预算/是否存在用户消息
 */
export function trimChatMemoryMessages(messages: ChatMemoryMessage[], maxTokens: number) {
  const windowMessages = [...messages];
  const overflowMessages: ChatMemoryMessage[] = [];
  const getLastUserIndex = () => windowMessages.map(item => item.role).lastIndexOf("user");
  let tokenCount = windowMessages.reduce((sum, item) => sum + item.tokens + MESSAGE_TOKEN_OVERHEAD, 0);

  while (tokenCount > maxTokens) {
    const lastUserIndex = getLastUserIndex();
    // 首条就是最新用户消息时不能再裁剪，避免把当前问题删掉后发送空请求
    if (windowMessages.length === 0 || lastUserIndex === 0) break;

    const removed = windowMessages.shift()!;
    tokenCount -= removed.tokens + MESSAGE_TOKEN_OVERHEAD;
    overflowMessages.push(removed);
  }

  return {
    windowMessages,
    overflowMessages,
    tokenCount,
    exceedsBudget: tokenCount > maxTokens,
    hasCurrentUser: getLastUserIndex() >= 0,
  };
}

/**
 * 统计最新用户消息及其后消息的最低 token 需求
 */
export function getCurrentUserMinTokens(messages: ChatMemoryMessage[]): number {
  const lastUserIndex = messages.map(item => item.role).lastIndexOf("user");
  if (lastUserIndex < 0) return 0;
  return messages.slice(lastUserIndex).reduce((sum, item) => sum + item.tokens + MESSAGE_TOKEN_OVERHEAD, 0);
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name); // 直接调用
  constructor(
    @InjectRepository(Chat) private readonly chat: Repository<Chat>,
    @InjectRepository(Message) private readonly message: Repository<Message>,
    @InjectRepository(User) private readonly user: Repository<User>,
    private readonly aiService: AIService
  ) {}

  /**
   * 输入无法安全放入模型上下文时，通过 SSE 返回可展示的错误，而不是发送空用户消息
   */
  private emitChatInputError(subject: Subject<{ data: ChatStreamEvent }>, content: string) {
    subject.next({ data: { type: "error", content, role: "assistant" } });
    subject.complete();
  }

  /**
   * 创建聊天流式响应
   *
   * @param chatId - 聊天ID
   * @param model - 模型名称，默认 deepseek-v4.1-flash-1017，可选 kimi-k3.1-pro / glm-5.4
   * @returns Observable 流,包含 reasoning(思考过程)、answer(回答内容)和 status(预处理阶段)
   * @throws Error 当找不到对应的聊天记录时
   *
   * @description
   * 该方法创建一个流式的聊天响应:
   * - 订阅后立即建立 SSE，再查询记录、压缩摘要，因此前端能实时收到压缩状态
   * - 使用 OpenAI API 创建流式对话
   * - 处理超时控制
   * - 解析并发送思考过程、回答内容和阶段状态
   * - 错误处理和资源清理
   */
  createChatStream(
    chatId: number,
    model: ChatModel | undefined,
    deepThink: boolean | undefined,
    request: Request
  ): Observable<{ data: ChatStreamEvent }> {
    const subject = new Subject<{ data: ChatStreamEvent }>();
    const abortController = new AbortController();

    return new Observable(observer => {
      const subscription = subject.subscribe(observer);
      // 订阅后才启动异步处理，确保压缩阶段事件不会在 SSE 建立前丢失
      void this.runChatStream(chatId, model, deepThink, request, subject, abortController);
      return () => {
        abortController.abort();
        subscription.unsubscribe();
      };
    });
  }

  /**
   * 执行查询、历史压缩和模型流式请求
   */
  private async runChatStream(
    chatId: number,
    model: ChatModel | undefined,
    deepThink: boolean | undefined,
    request: Request,
    subject: Subject<{ data: ChatStreamEvent }>,
    abortController: AbortController
  ) {
    try {
      // 强制校验会话归属当前用户，防止遍历 chatId 越权读取他人对话上下文
      const token = request.get("authorization");
      const userInfo = getTokenUserInfo(token);
      const numericChatId = Number(chatId);

      const [chat, latestMessage] = await Promise.all([
        this.chat.findOne({ where: { id: numericChatId, user: { id: userInfo.id } } }),
        this.message.find({
          where: { chat: { id: numericChatId } },
          // 时间戳相同时用 id 兜底，保证顺序稳定
          order: { timestamp: "DESC", id: "DESC" },
          take: MAX_WINDOW_MESSAGES, // 多轮对话，先取最近若干条，后续再按 token 预算与完整回合裁剪
        }),
      ]);

      if (!chat) {
        throw new Error("Chat not found or access denied");
      }

      const rawMessages = latestMessage
        ? latestMessage
            .reverse()
            .map(item => item.content.messages)
            .flat()
        : [];

      // 计算 tokens（统一封装，避免口径漂移）
      const tokenizer = get_encoding("cl100k_base"); // 通用编码
      const countTokens = (text: string) => tokenizer.encode(text || "").length;

      // 未显式指定模型时,由 AI_DEFAULT_MODEL 决定（线上默认 deepseek-v4.1-flash-1017）
      const chatConfig = this.aiService.getChatConfig(model, deepThink);

      // 各模型真实上下文窗口（输入上限）。未列出的模型统一按 8192 处理
      const MODEL_CONTEXT_MAP: Record<string, number> = {
        "deepseek-v4.1-flash-1017": 32768,
        "kimi-k3.1-pro": 131072,
        "glm-5.4": 131072,
        "qwen3.5:9b": 32768,
      };
      const modelContext = MODEL_CONTEXT_MAP[chatConfig.model] ?? 8192;
      // 从上下文窗口中预留输出空间（预留 25% 给回答，避免输入吃满导致无空间输出）
      const maxInputTokens = Math.floor(modelContext * 0.75);

      // 有效消息（过滤空内容），并统计每条 token
      const validMessages: ChatMemoryMessage[] = rawMessages
        .filter(message => message?.role && message?.content)
        .map(message => ({ role: message.role, content: message.content, tokens: countTokens(message.content) }));

      // 最新用户消息拥有最高优先级：不存在时不再发送空消息，单条超限时直接提示用户
      const currentUserMinTokens = getCurrentUserMinTokens(validMessages);
      if (currentUserMinTokens === 0) {
        this.emitChatInputError(subject, CHAT_INPUT_MISSING_MESSAGE);
        return;
      }
      if (currentUserMinTokens > maxInputTokens) {
        this.emitChatInputError(subject, CHAT_INPUT_TOO_LONG_MESSAGE);
        return;
      }

      const existingSummaryMessage = buildChatSummaryMessage(chat.summary);
      const existingSummaryTokens = existingSummaryMessage
        ? countTokens(existingSummaryMessage.content) + MESSAGE_TOKEN_OVERHEAD
        : 0;

      // 先按现有摘要占用做一次预算检查，确定本轮是否需要压缩
      const preliminaryPlan = trimChatMemoryMessages(validMessages, maxInputTokens - existingSummaryTokens);
      const shouldCompress =
        preliminaryPlan.overflowMessages.length > 0 ||
        preliminaryPlan.exceedsBudget ||
        latestMessage.length >= MAX_WINDOW_MESSAGES;

      let windowMessages: ChatMemoryMessage[];
      let effectiveSummary = chat.summary;

      if (!shouldCompress) {
        windowMessages = preliminaryPlan.windowMessages;
      } else {
        const summaryPrefixTokens = countTokens(SUMMARY_CONTEXT_PREFIX) + MESSAGE_TOKEN_OVERHEAD;
        // 当前问题优先于摘要：空间不足时缩小甚至放弃摘要，也不裁掉最新用户消息
        const summaryTokenBudget = Math.min(
          SUMMARY_MAX_TOKENS,
          Math.max(0, maxInputTokens - currentUserMinTokens - summaryPrefixTokens)
        );
        const summaryReserveTokens =
          summaryTokenBudget > 0 ? summaryPrefixTokens + summaryTokenBudget : 0;

        // 压缩前就为“前缀 + 限长后的摘要”预留空间，避免生成摘要后再次挤出本轮窗口
        const memoryPlan = trimChatMemoryMessages(validMessages, maxInputTokens - summaryReserveTokens);
        if (memoryPlan.exceedsBudget) {
          this.emitChatInputError(subject, CHAT_INPUT_TOO_LONG_MESSAGE);
        return;
        }

        windowMessages = memoryPlan.windowMessages;
        const overflowMessages = [...memoryPlan.overflowMessages];

        // 按「完整回合」对齐：确保第一条不是孤立的 assistant 消息（半回合）
        while (windowMessages.length > 0 && windowMessages[0].role === "assistant") {
          overflowMessages.push(windowMessages.shift()!);
        }

        // 达摘要阈值时，把窗口内较早消息也转入摘要，仅保留最近 SUMMARY_KEEP_RECENT 条
        if (windowMessages.length > SUMMARY_KEEP_RECENT) {
          const moved = windowMessages.splice(0, windowMessages.length - SUMMARY_KEEP_RECENT);
          // 若移出后首条是 assistant，继续前移直到首条是 user
          while (windowMessages.length > 0 && windowMessages[0].role === "assistant") {
            moved.push(windowMessages.shift()!);
          }
          overflowMessages.push(...moved);
        }

        // 关键顺序：本轮请求前先完成压缩，新摘要立即参与当前回答，不再回答后才补写
        if (summaryTokenBudget > 0 && overflowMessages.length > 0) {
          subject.next({ data: { type: "status", stage: "summarizing", role: "assistant" } });
          const nextSummary = await this.compressHistoryToSummary(
            chatId,
            overflowMessages,
            chat.summary,
            chatConfig,
            summaryTokenBudget,
            countTokens
          );
          // 无论摘要成功还是失败都结束压缩状态，避免前端一直显示“整理中”
          subject.next({ data: { type: "status", stage: "ready", role: "assistant" } });
          effectiveSummary = nextSummary ?? chat.summary;
        } else {
          effectiveSummary = summaryTokenBudget > 0 ? chat.summary : null;
        }
      }

      // 摘要失败时旧摘要可能偏大，按实际大小再校验一次；空间不足时优先放弃摘要
      const summaryTokens = effectiveSummary
        ? countTokens(buildChatSummaryMessage(effectiveSummary)!.content) + MESSAGE_TOKEN_OVERHEAD
        : 0;
      let finalPlan = trimChatMemoryMessages(windowMessages, maxInputTokens - summaryTokens);
      if (finalPlan.exceedsBudget && effectiveSummary) {
        effectiveSummary = null;
        finalPlan = trimChatMemoryMessages(windowMessages, maxInputTokens);
      }
      if (finalPlan.exceedsBudget) {
        this.emitChatInputError(subject, CHAT_INPUT_TOO_LONG_MESSAGE);
        return;
      }
      if (!finalPlan.hasCurrentUser) {
        this.emitChatInputError(subject, CHAT_INPUT_MISSING_MESSAGE);
        return;
      }
      windowMessages = finalPlan.windowMessages;

      // 组装最终 messages：system 摘要上下文 + 滑动窗口内的原始消息
      const messages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];
      const finalSummaryMessage = buildChatSummaryMessage(effectiveSummary);
      if (finalSummaryMessage) {
        messages.push(finalSummaryMessage);
      }

      for (const m of windowMessages) {
        messages.push({ role: m.role, content: m.content });
      }

      // 根据 provider 组装统一的流式请求参数
      const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
        model: chatConfig.model,
        messages,
        stream: true,
      };

      if (chatConfig.reasoningEffort) {
        // SDK 类型未声明 "none"（Ollama 关闭思考的取值），这里按字面传递
        requestBody.reasoning_effort = chatConfig.reasoningEffort as OpenAI.Chat.Completions.ChatCompletionCreateParams["reasoning_effort"];
      }

      // AbortController 超时控制（必须在发起请求前建好，才能真正取消上游）
      // 注意：本地 thinking 模型首 token 可能要 1~3 分钟（思考链很长），30s 会误杀，这里放宽到 180s
      // 压缩期间用户可能已停止生成，不再发起主模型请求
      if (abortController.signal.aborted) return;

      const timeout = setTimeout(() => {
        abortController.abort("Stream timeout after 180 seconds");
      }, 180000);

      const stream = await chatConfig.client.chat.completions.create(requestBody, {
        // 客户端断开/超时时取消上游请求，避免留下僵尸生成堵住（本地模型是串行排队）
        signal: abortController.signal,
      });

      let answerResult = ""; // 回答结果
      let reasoningResult = ""; // 推理结果

      (async () => {
        try {
          for await (const chunk of stream) {
            clearTimeout(timeout); // 收到数据后重置超时计时器

            if (!chunk.choices?.length) {
              this.logger.debug("Empty choices in chunk:", chunk);
              continue;
            }

            const delta = chunk.choices[0].delta as Delta;
            // 兼容两种思考字段：DeepSeek 系为 reasoning_content，Ollama 为 reasoning
            const reasoningDelta = delta.reasoning_content || delta.reasoning;

            // 思考过程
            if (reasoningDelta) {
              subject.next({
                data: { type: "reasoning", content: reasoningDelta, role: "assistant" },
              });
              reasoningResult += reasoningDelta;
            }
            // 回答
            if (delta.content) {
              subject.next({ data: { type: "answer", content: delta.content, role: "assistant" } });
              answerResult += delta.content;
            }

            // 检查是否结束（根据OpenAI流式响应结束标志）
            if (chunk.choices[0]?.finish_reason) {
              subject.next({ data: { type: "complete", role: "assistant" } });
              subject.complete();
              break; // 退出循环
            }
          }
          // 完成后添加 AI 回复的消息
          const message = new Message();
          message.content = {
            messages: { content: answerResult, role: "assistant", reasoningContent: reasoningResult },
          };
          message.role = "assistant";
          message.timestamp = new Date();
          message.chat = chat; // 关联 chat 实体
          await this.message.save(message);

          subject.complete();
        } catch (error) {
          if (!abortController.signal.aborted) {
            this.logger.error("Stream processing error:", error);
            subject.error(error);
          }
        } finally {
          clearTimeout(timeout);
        }
      })();
    } catch (error) {
      this.logger.error("Initialization failed:", error);
      subject.error(error);
    }
  }

  /**
   * 限制摘要 token 数，在字符上限之外保证摘要本身不会挤占当前问题的输入空间
   */
  private limitSummaryTokens(summary: string, maxTokens: number, countTokens: (text: string) => number): string {
    if (maxTokens <= 0) return "";
    if (countTokens(summary) <= maxTokens) return summary;

    // 二分查找满足 token 预算的最长前缀
    let low = 0;
    let high = summary.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (countTokens(summary.slice(0, middle)) <= maxTokens) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return summary.slice(0, low).trim();
  }

  /**
   * 把滑出窗口的旧消息压缩成摘要并回写 chat.summary，供本轮请求立即使用
   *
   * @param chatId 会话 ID
   * @param overflow 滑出滑动窗口的旧消息（按时间正序）
   * @param existingSummary 已有摘要；存在时在其基础上增量合并
   * @param chatConfig 当前对话的模型配置，本地与云端模型均可生成摘要
   * @param maxTokens 摘要允许占用的最大 token 数
   * @param countTokens 与主请求一致的 token 计数方法
   * @returns 成功返回已限长并写入数据库的新摘要；失败返回 null，由调用方保留旧摘要降级
   *
   * @description
   * - 失败只记录日志，不影响主流程
   * - 摘要跟随当前对话模型，本地 thinking 模型由 AIService 关闭思考
   * - 摘要只保留「对后续对话有价值」的信息，避免无限膨胀
   */
  private async compressHistoryToSummary(
    chatId: number,
    overflow: ChatMemoryMessage[],
    existingSummary: string | null | undefined,
    chatConfig: AIClientConfig,
    maxTokens: number,
    countTokens: (text: string) => number
  ): Promise<string | null> {
    if (overflow.length === 0) return null;

    try {
      const summary = await this.aiService.getDialogueSummary(overflow, existingSummary, chatConfig);
      if (!summary) return null;

      const nextSummary = this.limitSummaryTokens(summary.trim().slice(0, 2000), maxTokens, countTokens);
      if (!nextSummary) return null;

      await this.chat.update({ id: chatId }, { summary: nextSummary });
      this.logger.log(`会话 ${chatId} 摘要已更新（长度 ${nextSummary.length}）`);
      return nextSummary;
    } catch (error) {
      this.logger.warn(`会话 ${chatId} 摘要压缩失败（保留旧摘要）：${(error as Error)?.message}`);
      return null;
    }
  }
  /**
   * 根据对话消息生成对话标题
   *
   * @param messages - 对话消息内容
   * @returns 返回生成的标题字符串
   *
   * @description
   * 该方法通过 OpenAI API 分析对话内容,生成一个简洁准确的中文标题
   * - 标题长度不超过15个字
   * - 准确反映代码或问题的核心内容
   * - 优先使用中文描述
   * - 避免使用模糊词汇,尽量具体
   *
   * @throws 如果 OpenAI 服务未初始化或API调用失败
   */
  async getDialogueTitle(messages: ChatMessageDto) {
    // 动态注入提示词
    const promptMessages: ChatMessageDto[] = [
      {
        role: "user",
        content:
          "你是一个专业的代码分析助手，擅长从代码和问题描述中提取精准的标题。" +
          "请根据以下信息生成一个简洁、准确的标题，避免冗余描述。",
      },
      messages,
      {
        role: "user",
        content:
          "请根据上述内容生成一个标题，要求：\n" +
          "- 简洁（不超过15个字）\n" +
          "- 准确反映代码或问题的核心\n" +
          "- 使用中文（如果适用）\n" +
          "- 避免模糊词汇（如'问题'、'错误'），尽量具体（如'数组越界异常处理'）",
      },
    ];
    // 标题生成统一复用默认模型（线上为 deepseek-v4.1-flash-1017）
    const chatConfig = this.aiService.getDefaultChatConfig(false);
    const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: chatConfig.model,
      messages: promptMessages,
      // 限长：本地 thinking 模型不设上限会生成大量思考内容，拖到几分钟
      max_tokens: 96,
    };

    if (chatConfig.reasoningEffort) {
      // 标题只需要短输出，本地 thinking 模型直接用 none 跳过思考
      requestBody.reasoning_effort = chatConfig.reasoningEffort as OpenAI.Chat.Completions.ChatCompletionCreateParams["reasoning_effort"];
    }

    const completion = await chatConfig.client.chat.completions.create(requestBody, {
      // 兜底超时，避免请求无限挂起占用队列
      signal: AbortSignal.timeout(60_000),
    });
    const title = completion.choices[0].message.content;
    return title;
  }
  /**
   * 创建新的聊天记录
   *
   * @param createChatDto - 创建聊天的数据传输对象
   * @param request - HTTP请求对象，用于获取授权token
   * @returns 返回创建的聊天记录ID
   *
   * @description
   * 该方法首先验证用户身份，然后检查是否存在该用户的聊天记录：
   * - 如果存在，则向现有聊天记录添加新消息
   * - 如果不存在，则创建新的聊天记录
   *
   * 每条消息都包含内容、角色和时间戳信息
   */
  async create(createChatDto: CreateChatDto, request: Request) {
    const token = request.get("authorization");
    const userInfo = getTokenUserInfo(token);
    const { chatId, ...rest } = createChatDto;
    let title = "";

    // 获取用户信息
    const userRes = await this.user.findOne({
      where: { id: userInfo.id },
      relations: ["chats"],
    });

    let chatRes: Chat;
    // 新消息
    if (chatId === 0) {
      // 新建聊天记录（自动绑定当前用户）
      // ⚠️ 标题生成要调用大模型，本地小模型可能要几十秒甚至几分钟，
      // 不能阻塞建会话，否则前端 10s 超时表现为"创建聊天失败"。
      // 这里先用首条消息截断作为占位标题，保存后异步生成并回写。
      title = this.buildFallbackTitle(createChatDto.messages);
      chatRes = new Chat();
      chatRes.user = userRes; // 绑定用户
      chatRes.title = title;
      chatRes.messages = [];
    } else {
      // 查询现有聊天记录时，强制校验用户所有权
      chatRes = await this.chat.findOne({
        where: {
          id: chatId,
          user: { id: userInfo.id }, // 只查当前用户的 chat
        },
        relations: ["messages"],
      });

      if (!chatRes) {
        throw new Error("Chat not found or access denied");
      }
    }

    // 创建新消息
    const message = new Message();
    message.content = rest;
    message.role = "user";
    message.timestamp = new Date();

    if (chatRes) {
      // 如果聊天记录已存在，添加新消息
      chatRes.messages = [...(chatRes.messages || []), message];
      await this.chat.save(chatRes);
    } else {
      // 如果聊天记录不存在，创建新聊天记录
      chatRes = new Chat();
      chatRes.user = userRes;
      chatRes.messages = [message];
      await this.chat.save(chatRes); // cascade 会自动保存 messages
    }

    // 新会话：异步补真实标题，失败不影响会话创建
    if (chatId === 0) {
      void this.fillTitleAsync(chatRes.id, createChatDto.messages);
    }

    return { id: chatRes.id, title };
  }

  /**
   * 生成占位标题（不依赖大模型，保证建会话接口快速返回）
   * @param messages 首条消息
   * @returns 截断后的标题
   */
  private buildFallbackTitle(messages: ChatMessageDto): string {
    const content = (messages?.content || "").replace(/\s+/g, " ").trim();
    if (!content) return "新对话";
    return content.length > 15 ? content.slice(0, 15) : content;
  }

  /**
   * 异步生成会话标题并回写数据库
   * @description 失败只记录日志，不影响已创建的会话与占位标题
   */
  private async fillTitleAsync(chatId: number, messages: ChatMessageDto) {
    try {
      // 本地模型（Ollama 等）推理极慢，且请求是串行排队：生成标题会把首轮回答堵住几分钟，
      // 这里直接跳过，保留占位标题。
      const providerConfig = this.aiService.getDefaultChatConfig();
      if (providerConfig.provider !== "bailian") {
        this.logger.log(`当前为本地模型（${providerConfig.model}），跳过标题生成，沿用占位标题`);
        return;
      }

      const generated = await this.getDialogueTitle(messages);
      const nextTitle = (generated || "").replace(/\s+/g, " ").trim().slice(0, 30);
      if (!nextTitle || nextTitle === this.buildFallbackTitle(messages)) return;
      await this.chat.update({ id: chatId }, { title: nextTitle });
      this.logger.log(`会话 ${chatId} 标题已更新：${nextTitle}`);
    } catch (error) {
      this.logger.warn(`会话 ${chatId} 标题生成失败（保留占位标题）：${(error as Error)?.message}`);
    }
  }
  /**
   * 获取当前用户的所有聊天会话ID和标题
   * @param request HTTP请求对象，需包含Authorization头
   * @returns 返回按创建时间降序排列的聊天会话数组，包含id和title字段
   */
  async getUserChatMenu(request: Request) {
    const token = request.get("authorization");
    const userInfo = getTokenUserInfo(token);
    const chatRes = await this.chat.find({
      where: { user: { id: userInfo.id } },
      // select: ["id"],
    });
    return chatRes
      .sort((a, b) => b.createDate.getTime() - a.createDate.getTime())
      .map(item => ({
        id: item.id,
        title: item.title,
      }));
  }
  /**
   * 获取用户的消息历史记录
   *
   * @param request 请求对象，包含authorization头部和chatId查询参数
   * @returns 返回指定聊天ID的消息记录或用户的所有消息记录
   * @description 根据请求中的token验证用户身份，若提供chatId则返回该聊天的消息，否则返回用户所有聊天记录
   */
  async getMessagesHistory(request: Request) {
    const token = request.get("authorization");
    const chatId = request.query.chatId;
    const userInfo = getTokenUserInfo(token);
    if (chatId) {
      const chatRes = await this.chat.findOne({
        where: { id: Number(chatId), user: { id: userInfo.id } },
        relations: ["messages"],
      });
      const { id, createDate } = chatRes;
      const messages = this.handleMessageContent(chatRes);
      return {
        id,
        createDate,
        messages,
      };
    }
    const chatResList = await this.chat.find({
      where: { user: { id: userInfo.id } },
      relations: ["messages"],
    });
    const messagesList = chatResList.map(item => ({
      id: item.id,
      createDate: item.createDate,
      messages: this.handleMessageContent(item),
    }));
    return messagesList;
  }

  /**
   * 处理聊天消息内容，提取角色、内容和时间戳信息
   * @param chat 包含消息列表的聊天对象
   * @returns 返回处理后的消息列表，包含角色、内容和时间戳字段
   */
  handleMessageContent(chat: Chat) {
    let list = [];
    for (let index = 0; index < chat.messages.length; index++) {
      const item = chat.messages[index];
      list.push({
        role: item.role,
        content: item.content.messages.content,
        timestamp: item.timestamp,
        reasoningContent: item.content.messages?.reasoningContent ?? null,
      });
    }
    return list;
  }

  /**
   * 删除指定聊天记录
   *
   * @param request 请求对象，包含授权token和查询参数chatId
   * @throws HttpException 当缺少必要参数、聊天记录不存在或用户无权访问时抛出异常
   * @returns 删除成功返回null，失败抛出异常
   */
  async deleteChat(request: Request) {
    // 输入验证
    if (!request.query.chatId) {
      this.logger.error("Missing chatId in request query");
      throw new HttpException("缺少 chatId 参数", HttpStatus.BAD_REQUEST);
    }
    const token = request.get("authorization");
    const chatId = Number(request.query.chatId);
    const userInfo = getTokenUserInfo(token);
    // 直接执行删除操作，通过 where 条件确保用户权限
    const result = await this.chat.delete({ id: chatId, user: { id: userInfo.id } });
    if (result.affected === 0) {
      this.logger.error(`Failed to delete chat with chatId: ${chatId}`);
      throw new HttpException(`chatId：${chatId} 不存在或无权访问`, HttpStatus.BAD_REQUEST);
    }

    return null;
  }

  /**
   * 删除指定对话中最后一条 assistant 消息（用于重新生成）
   *
   * @param request 请求对象，包含授权 token 和查询参数 chatId
   * @throws HttpException 当缺少 chatId 或对话不存在、无权访问时抛出异常
   * @returns 删除成功返回 null，没有可删除的 assistant 消息时也返回 null（幂等）
   */
  async deleteLastAssistant(request: Request) {
    if (!request.query.chatId) {
      throw new HttpException("缺少 chatId 参数", HttpStatus.BAD_REQUEST);
    }
    const token = request.get("authorization");
    const chatId = Number(request.query.chatId);
    const userInfo = getTokenUserInfo(token);
    // 先确认对话归属当前用户，防止越权删除他人消息
    const chat = await this.chat.findOne({ where: { id: chatId, user: { id: userInfo.id } } });
    if (!chat) {
      throw new HttpException(`chatId：${chatId} 不存在或无权访问`, HttpStatus.BAD_REQUEST);
    }
    const lastAssistant = await this.message.findOne({
      where: { chat: { id: chatId }, role: "assistant" },
      order: { timestamp: "DESC", id: "DESC" },
    });
    if (lastAssistant) {
      await this.message.delete({ id: lastAssistant.id });
    }
    return null;
  }

  /**
   * 更新指定聊天记录的标题
   *
   * @param request 请求对象，包含授权 token、chatId 和 title 查询参数
   * @throws HttpException 当缺少必要参数、标题过长、聊天记录不存在或用户无权访问时抛出异常
   * @returns 更新成功返回 null，失败抛出异常
   */
  async updateChatTitle(request: Request) {
    if (!request.body.id || !request.body.title) {
      throw new HttpException("缺少参数", HttpStatus.BAD_REQUEST);
    }
    const token = request.get("authorization");
    const id = Number(request.body.id);
    const title = request.body.title;
    if (typeof title === "string" && title.length > 30) {
      throw new HttpException("标题长度不能超过 30 个字符", HttpStatus.BAD_REQUEST);
    }
    const userInfo = getTokenUserInfo(token);
    const result = await this.chat.update({ id, user: { id: userInfo.id } }, { title: title as string });
    if (result.affected === 0) {
      throw new HttpException(`chatId：${id} 不存在或无权访问`, HttpStatus.BAD_REQUEST);
    }
    return null;
  }
}
