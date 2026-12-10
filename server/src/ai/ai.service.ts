import { Injectable, InternalServerErrorException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import OpenAI from "openai";

// 当前使用的 DeepSeek 模型（主模型）
export const DEEPSEEK_PRIMARY_MODEL = "deepseek-v4.1-flash" as const;
// 主模型不可用时的备用模型
export const DEEPSEEK_FALLBACK_MODEL = "deepseek-v4.1-flash-1017" as const;
export type DeepseekModel = typeof DEEPSEEK_PRIMARY_MODEL | typeof DEEPSEEK_FALLBACK_MODEL;
// 自定义 AI 可选模型
export type CustomAIModel = "gpt-5.4" | "qwen3.5:9b";
// 当前聊天模块支持的所有模型
export type ChatModel = DeepseekModel | CustomAIModel;

// 本地 Ollama 模型（通过 OpenAI compatible 接口访问）
export const LOCAL_OLLAMA_MODEL = "qwen3.5:9b" as const;
// 当前聊天模块支持的 AI 提供商
export type AIProvider = "openai_compatible" | "deepseek";
// OpenAI Compatible 推理强度
export type OpenAIReasoningEffort = "low" | "medium" | "high";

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
   * - 未配置或配置为 DeepSeek 模型时，走百炼 DeepSeek（保持生产部署行为不变）
   * - 配置为 qwen3.5:9b 时，走本地 Ollama（OpenAI compatible 接口）
   * @returns 默认模型的客户端配置
   */
  getDefaultChatConfig(): AIClientConfig {
    const configured = this.configService.get<string>("AI_DEFAULT_MODEL");
    if (configured === LOCAL_OLLAMA_MODEL) {
      return this.createOpenAICompatibleConfig(LOCAL_OLLAMA_MODEL);
    }
    return this.createDeepseekConfig(DEEPSEEK_PRIMARY_MODEL);
  }

  /**
   * 获取备用模型配置（主模型不可用时回退）
   */
  getFallbackChatConfig(): AIClientConfig {
    return this.createDeepseekConfig(DEEPSEEK_FALLBACK_MODEL);
  }

  /**
   * 执行 AI 调用，DeepSeek 主模型失败时自动回退到备用模型
   * @param config 主模型配置
   * @param call 实际调用逻辑，回退时会收到备用模型配置
   * @returns 调用结果
   */
  async withFallback<T>(config: AIClientConfig, call: (config: AIClientConfig) => Promise<T>): Promise<T> {
    try {
      return await call(config);
    } catch (error) {
      if (config.provider !== "deepseek" || config.model === DEEPSEEK_FALLBACK_MODEL) {
        throw error;
      }

      this.logger.warn(`主模型 ${config.model} 调用失败，回退到备用模型 ${DEEPSEEK_FALLBACK_MODEL}: ${error}`);
      return await call(this.getFallbackChatConfig());
    }
  }

  /**
   * 根据模型名称获取对应的聊天配置
   * @param model 模型名称,未传或非 DeepSeek 模型时走主模型
   * @returns 标准化后的客户端配置
   */
  getChatConfig(model?: string): AIClientConfig {
    if (this.isDeepseekModel(model)) {
      return this.createDeepseekConfig(model);
    }

    if (model === LOCAL_OLLAMA_MODEL) {
      return this.createOpenAICompatibleConfig(LOCAL_OLLAMA_MODEL);
    }

    return this.getDefaultChatConfig();
  }

  /**
   * 创建自定义 OpenAI Compatible 客户端配置
   * @param modelOverride 显式指定的模型；未提供时读取 OPENAI_COMPATIBLE_MODEL
   * @returns 自定义 AI 客户端、模型和推理强度
   */
  private createOpenAICompatibleConfig(modelOverride?: CustomAIModel): AIClientConfig {
    const apiKey = this.getRequiredConfig("OPENAI_COMPATIBLE_API_KEY");
    const baseURL = this.getRequiredConfig("OPENAI_COMPATIBLE_BASE_URL");
    const model = (modelOverride ||
      this.configService.get<string>("OPENAI_COMPATIBLE_MODEL") ||
      "gpt-5.4") as CustomAIModel;
    const reasoningEffort = this.getReasoningEffort();

    this.logger.log(`使用自定义 AI 模型: ${model} @ ${baseURL}, reasoning=${reasoningEffort}`);

    return {
      client: new OpenAI({ apiKey, baseURL }),
      provider: "openai_compatible",
      model,
      reasoningEffort,
    };
  }

  /**
   * 创建 DeepSeek 客户端配置
   * @param model DeepSeek 模型名称
   * @returns DeepSeek 对应客户端和模型配置
   */
  private createDeepseekConfig(model: DeepseekModel): AIClientConfig {
    const apiKey = this.getRequiredConfig("DATABASE_DASHSCOPE_API_KEY");
    const baseURL = this.getRequiredConfig("DATABASE_DASHSCOPE_API_URL");

    this.logger.log(`使用 DeepSeek 模型: ${model} @ ${baseURL}`);

    return {
      client: new OpenAI({ apiKey, baseURL }),
      provider: "deepseek",
      model,
    };
  }

  /**
   * 获取自定义 AI 的推理强度
   * @returns 兼容 OpenAI SDK 的推理强度值
   */
  private getReasoningEffort(): OpenAIReasoningEffort {
    const configured = this.configService.get<string>("OPENAI_COMPATIBLE_REASONING_EFFORT")?.toLowerCase();
    if (configured === "medium" || configured === "high") {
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
   * 判断当前模型是否为 DeepSeek 模型
   * @param model 模型名称
   * @returns 是否为支持的 DeepSeek 模型
   */
  private isDeepseekModel(model?: string): model is DeepseekModel {
    return model === DEEPSEEK_PRIMARY_MODEL || model === DEEPSEEK_FALLBACK_MODEL;
  }
}
