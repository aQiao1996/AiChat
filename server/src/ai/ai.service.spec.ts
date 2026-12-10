import { ConfigService } from "@nestjs/config";
import { InternalServerErrorException } from "@nestjs/common";
import { AIService, type AIClientConfig } from "./ai.service";

describe("AIService", () => {
  const createConfigService = (values: Record<string, string | undefined>) =>
    ({
      get: jest.fn((key: string) => values[key]),
    }) as unknown as ConfigService;

  const bailianEnv = {
    DATABASE_DASHSCOPE_API_KEY: "bailian-key",
    DATABASE_DASHSCOPE_API_URL: "https://dashscope.example.com/compatible-mode/v1",
  };

  it("uses deepseek-v4.1-flash-1017 as the default model", () => {
    const service = new AIService(createConfigService(bailianEnv));

    const config = service.getDefaultChatConfig();

    expect(config.provider).toBe("bailian");
    expect(config.model).toBe("deepseek-v4.1-flash-1017");
    expect(config.reasoningEffort).toBeUndefined();
  });

  it.each(["deepseek-v4.1-flash-1017", "kimi-k3.1-pro", "glm-5.4"])(
    "routes explicit %s to the bailian client",
    model => {
      const service = new AIService(createConfigService(bailianEnv));

      const config = service.getChatConfig(model);

      expect(config.provider).toBe("bailian");
      expect(config.model).toBe(model);
    }
  );

  it("routes AI_DEFAULT_MODEL=qwen3.5:9b to the local OpenAI compatible client", () => {
    const service = new AIService(
      createConfigService({
        ...bailianEnv,
        AI_DEFAULT_MODEL: "qwen3.5:9b",
        OPENAI_COMPATIBLE_API_KEY: "ollama",
        OPENAI_COMPATIBLE_BASE_URL: "http://host.docker.internal:11434/v1",
      })
    );

    const config = service.getDefaultChatConfig();

    expect(config.provider).toBe("openai_compatible");
    expect(config.model).toBe("qwen3.5:9b");
    expect(config.reasoningEffort).toBe("low");
  });

  it("routes an unknown model name to the local OpenAI compatible client", () => {
    const service = new AIService(
      createConfigService({
        ...bailianEnv,
        OPENAI_COMPATIBLE_API_KEY: "ollama",
        OPENAI_COMPATIBLE_BASE_URL: "http://host.docker.internal:11434/v1",
      })
    );

    const config = service.getChatConfig("llama3.2:3b");

    expect(config.provider).toBe("openai_compatible");
    expect(config.model).toBe("llama3.2:3b");
  });

  it("throws a clear error when bailian config is missing", () => {
    const service = new AIService(createConfigService({}));

    expect(() => service.getDefaultChatConfig()).toThrow(InternalServerErrorException);
    expect(() => service.getDefaultChatConfig()).toThrow("缺少 AI 配置项: DATABASE_DASHSCOPE_API_KEY");
  });

  it("uses the provided local config for summaries and disables thinking", async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: "LOCAL_SUMMARY" } }] });
    const client = { chat: { completions: { create } } };
    const config = {
      client,
      provider: "openai_compatible",
      model: "local-model",
      reasoningEffort: "high",
    } as unknown as AIClientConfig;
    const service = new AIService(createConfigService(bailianEnv));

    const summary = await service.getDialogueSummary([{ role: "user", content: "问题" }], "旧摘要", config);

    expect(summary).toBe("LOCAL_SUMMARY");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      model: "local-model",
      max_tokens: 512,
      reasoning_effort: "none",
    });
  });

  it("does not send reasoning_effort for a bailian summary", async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: "CLOUD_SUMMARY" } }] });
    const config = {
      client: { chat: { completions: { create } } },
      provider: "bailian",
      model: "deepseek-v4.1-flash-1017",
    } as unknown as AIClientConfig;
    const service = new AIService(createConfigService(bailianEnv));

    await service.getDialogueSummary([{ role: "user", content: "问题" }], null, config);

    expect(create.mock.calls[0][0].model).toBe("deepseek-v4.1-flash-1017");
    expect(create.mock.calls[0][0]).not.toHaveProperty("reasoning_effort");
  });
});
