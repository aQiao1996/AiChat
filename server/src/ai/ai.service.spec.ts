import { ConfigService } from "@nestjs/config";
import { InternalServerErrorException } from "@nestjs/common";
import { AIService } from "./ai.service";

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
});
