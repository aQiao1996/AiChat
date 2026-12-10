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
   * - 未配置：走百炼默认模型 deepseek-v4.1-flash-1017
   * - 配置为百炼模型之一：走百炼对应模型
   * - 配置为其他名称（如 qwen3.5:9b）：走 OpenAI compatible 接口，由 OPENAI_COMPATIBLE_BASE_URL 指向本地 Ollama
   * @returns 默认模型的客户端配置
   */
  getDefaultChatConfig(): AIClientConfig {
    const configured = this.configService.get<string>("AI_DEFAULT_MODEL")?.trim();

    if (configured && this.isBailianModel(configured)) {
      return this.createBailianConfig(configured);
    }

    if (configured) {
      return this.createOpenAICompatibleConfig(configured);
    }

    return this.createBailianConfig(DEFAULT_BAILIAN_MODEL);
  }

  /**
   * 根据模型名称获取对应的聊天配置
   * @param model 模型名称；百炼模型走百炼，其他名称走 OpenAI compatible，未传时走默认配置
   * @returns 标准化后的客户端配置
   */
  getChatConfig(model?: string): AIClientConfig {
    if (this.isBailianModel(model)) {
      return this.createBailianConfig(model);
    }

    if (model) {
      return this.createOpenAICompatibleConfig(model);
    }

    return this.getDefaultChatConfig();
  }

  /**
   * 创建 OpenAI Compatible 客户端配置（本地 Ollama 等）
   * @param model 显式指定的模型名
   * @returns 自定义 AI 客户端、模型和推理强度
   */
  private createOpenAICompatibleConfig(model: string): AIClientConfig {
    const apiKey = this.getRequiredConfig("OPENAI_COMPATIBLE_API_KEY");
    const baseURL = this.getRequiredConfig("OPENAI_COMPATIBLE_BASE_URL");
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
   * 判断是否为百炼已启用的模型
   * @param model 模型名称
   * @returns 是否为百炼模型
   */
  private isBailianModel(model?: string): model is BailianModel {
    return !!model && (BAILIAN_MODELS as readonly string[]).includes(model);
  }
}
