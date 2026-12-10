import { Injectable, InternalServerErrorException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import OpenAI from "openai";

// 百炼 compatible-mode 当前启用的三个模型（与前端下拉选项、chat.controller 文档保持一致）
export const BAILIAN_MODELS = ["deepseek-v4.1-flash-1017", "kimi-k3.1-pro", "glm-5.4"] as const;
export type BailianModel = (typeof BAILIAN_MODELS)[number];
// 默认模型：三者中首字延迟最低、思考链最短
export const DEFAULT_BAILIAN_MODEL: BailianModel = "deepseek-v4.1-flash-1017";
// 聊天模块支持的模型：百炼模型 + 任意本地 Ollama 模型名（本地名不设限）
export type ChatModel = BailianModel | (string & {});
// 当前聊天模块支持的 AI 提供商
export type AIProvider = "openai_compatible" | "bailian";
// OpenAI Compatible 推理强度
// none = 关闭思考（Ollama 对 thinking 模型支持该取值，实测 qwen3.5:9b 传 none 后不再产出 reasoning 分片）
export type OpenAIReasoningEffort = "none" | "low" | "medium" | "high";

// 标准化后的 AI 客户端配置
export interface AIClientConfig {
  client: OpenAI;
  provider: AIProvider;
  model: ChatModel;
  reasoningEffort?: OpenAIReasoningEffort;
}

@Injectable()
export class AIService {
  private readonly logger = new Logger(AIService.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * 获取默认聊天配置
   * 通过 AI_DEFAULT_MODEL 环境变量切换本地/云端模型：
   * - 未配置：走百炼默认模型 deepseek-v4.1-flash-1017
   * - 配置为百炼模型之一：走百炼对应模型
   * - 配置为其他名称（如 qwen3.5:9b）：走 OpenAI compatible 接口，由 OPENAI_COMPATIBLE_BASE_URL 指向本地 Ollama
   * @param deepThink - 是否深度思考；显式 false 时关闭思考（仅对本 OpenAI compatible 端点的 thinking 模型生效）
   * @returns 默认模型的客户端配置
   */
  getDefaultChatConfig(deepThink?: boolean): AIClientConfig {
    const configured = this.configService.get<string>("AI_DEFAULT_MODEL")?.trim();

    if (configured && this.isBailianModel(configured)) {
      return this.createBailianConfig(configured);
    }

    if (configured) {
      return this.createOpenAICompatibleConfig(configured, deepThink);
    }

    return this.createBailianConfig(DEFAULT_BAILIAN_MODEL);
  }

  /**
   * 根据模型名称获取对应的聊天配置
   * @param model 模型名称；百炼模型走百炼，其他名称走 OpenAI compatible，未传时走默认配置
   * @param deepThink 是否深度思考；显式 false 时关闭思考
   * @returns 标准化后的客户端配置
   */
  getChatConfig(model?: string, deepThink?: boolean): AIClientConfig {
    if (this.isBailianModel(model)) {
      // 本地环境通常没有百炼 key，此时按默认配置（如本地 Ollama）处理，避免前端选了百炼模型就直接 500
      if (!this.configService.get<string>("DATABASE_DASHSCOPE_API_KEY")) {
        this.logger.warn(`未配置 DATABASE_DASHSCOPE_API_KEY，模型 ${model} 回落到默认模型`);
        return this.getDefaultChatConfig(deepThink);
      }
      // 百炼侧不接受 reasoning_effort=none，深度思考开关对其不生效，保持原有行为
      return this.createBailianConfig(model);
    }

    if (model) {
      return this.createOpenAICompatibleConfig(model, deepThink);
    }

    return this.getDefaultChatConfig(deepThink);
  }

  /**
   * 创建 OpenAI Compatible 客户端配置（本地 Ollama 等）
   * @param model 显式指定的模型名
   * @param deepThink 是否深度思考；false 时推理强度取 none
   * @returns 自定义 AI 客户端、模型和推理强度
   */
  private createOpenAICompatibleConfig(model: string, deepThink?: boolean): AIClientConfig {
    const apiKey = this.getRequiredConfig("OPENAI_COMPATIBLE_API_KEY");
    const baseURL = this.getRequiredConfig("OPENAI_COMPATIBLE_BASE_URL");
    const reasoningEffort = this.getReasoningEffort(deepThink);

    this.logger.log(`使用自定义 AI 模型: ${model} @ ${baseURL}, reasoning=${reasoningEffort}`);

    return {
      client: new OpenAI({ apiKey, baseURL }),
      provider: "openai_compatible",
      model,
      reasoningEffort,
    };
  }

  /**
   * 创建百炼客户端配置
   * @param model 百炼模型名称
   * @returns 百炼对应客户端和模型配置
   */
  private createBailianConfig(model: BailianModel): AIClientConfig {
    const apiKey = this.getRequiredConfig("DATABASE_DASHSCOPE_API_KEY");
    const baseURL = this.getRequiredConfig("DATABASE_DASHSCOPE_API_URL");

    this.logger.log(`使用百炼模型: ${model} @ ${baseURL}`);

    return {
      client: new OpenAI({ apiKey, baseURL }),
      provider: "bailian",
      model,
    };
  }

  /**
   * 获取自定义 AI 的推理强度
   * @param deepThink 是否深度思考；显式 false 时直接取 none（关闭思考）
   * @returns 兼容 OpenAI SDK 的推理强度值
   */
  private getReasoningEffort(deepThink?: boolean): OpenAIReasoningEffort {
    // 关闭深度思考：Ollama 兼容端点认 none，thinking 模型会跳过思考直接作答
    if (deepThink === false) {
      return "none";
    }

    const configured = this.configService.get<string>("OPENAI_COMPATIBLE_REASONING_EFFORT")?.toLowerCase();
    if (configured === "none" || configured === "medium" || configured === "high") {
      return configured;
    }

    return "low";
  }

  /**
   * 读取必填配置项
   * @param key 环境变量名称
   * @returns 对应配置值
   * @throws InternalServerErrorException 当配置缺失时抛出异常
   */
  private getRequiredConfig(key: string): string {
    const value = this.configService.get<string>(key);

    if (!value) {
      this.logger.error(`缺少 AI 配置项: ${key}`);
      throw new InternalServerErrorException(`缺少 AI 配置项: ${key}`);
    }

    return value;
  }

  /**
   * 判断是否为百炼已启用的模型
   * @param model 模型名称
   * @returns 是否为百炼模型
   */
  private isBailianModel(model?: string): model is BailianModel {
    return !!model && (BAILIAN_MODELS as readonly string[]).includes(model);
  }

  /**
   * 把一段历史对话压缩成摘要（用于「压缩摘要 + 滑动窗口」短期记忆）
   *
   * @param history 待压缩的历史消息（按时间正序）
   * @param existingSummary 已有摘要；传入后会在其基础上增量合并，而非从头压缩
   * @param chatConfig 当前对话的模型配置；未传时沿用默认配置，本地模型不再跳过摘要
   * @returns 生成的摘要文本；失败时返回 null（由调用方决定是否回退到原文）
   *
   * @description
   * - 摘要跟随当前对话模型，避免默认模型为本地模型时错误跳过压缩
   * - 本地 OpenAI compatible 模型关闭思考，云端百炼模型不传该参数
   * - 限长输出，避免本地 thinking 模型因长思考链拖慢整个流程
   * - 摘要只需保留「对后续对话仍有价值」的信息：已确定的目标、关键结论、用户偏好、待办事项
   */
  async getDialogueSummary(
    history: Array<{ role: "user" | "assistant"; content: string }>,
    existingSummary?: string | null,
    chatConfig: AIClientConfig = this.getDefaultChatConfig(false)
  ): Promise<string | null> {
    const historyText = history
      .map(item => `${item.role === "user" ? "用户" : "助手"}：${item.content}`)
      .join("\n");

    if (!historyText.trim()) return null;

    const promptMessages = [
      {
        role: "user" as const,
        content:
          "你是对话摘要助手。请把下面的对话历史压缩成一段简洁的中文摘要。" +
          "只保留对后续对话仍有价值的信息：已经确定的目标、关键结论、用户偏好与约束、尚未完成的待办事项。" +
          "省略寒暄、过程性描述和已经解决且不再相关的细节。",
      },
      ...(existingSummary
        ? [
            {
              role: "user" as const,
              content: `这是此前的对话摘要，请在它基础上合并更新，而不是丢弃：\n${existingSummary}`,
            },
          ]
        : []),
      { role: "user" as const, content: `需要摘要的对话历史：\n${historyText}` },
    ];

    const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: chatConfig.model,
      messages: promptMessages,
      max_tokens: 512,
    };

    if (chatConfig.provider === "openai_compatible") {
      // 摘要只需要短输出，无论主对话是否开启思考，本地摘要都显式关闭
      requestBody.reasoning_effort =
        "none" as OpenAI.Chat.Completions.ChatCompletionCreateParams["reasoning_effort"];
    }

    const completion = await chatConfig.client.chat.completions.create(requestBody, {
      signal: AbortSignal.timeout(60_000),
    });

    const summary = completion.choices[0]?.message?.content?.trim();
    return summary || null;
  }
}
