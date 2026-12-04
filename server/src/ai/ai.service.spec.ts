import { ConfigService } from "@nestjs/config";
import { InternalServerErrorException } from "@nestjs/common";
import { AIService } from "./ai.service";

describe("AIService", () => {
  const createConfigService = (values: Record<string, string | undefined>) =>
    ({
      get: jest.fn((key: string) => values[key]),
    }) as unknown as ConfigService;

  it("uses deepseek-v4.1-flash by default", () => {
    const service = new AIService(
      createConfigService({
        DATABASE_DASHSCOPE_API_KEY: "deepseek-key",
        DATABASE_DASHSCOPE_API_URL: "https://dashscope.example.com/compatible-mode/v1",
      })
    );

    const config = service.getDefaultChatConfig();

    expect(config.provider).toBe("deepseek");
    expect(config.model).toBe("deepseek-v4.1-flash");
    expect(config.reasoningEffort).toBeUndefined();
  });

  it("routes explicit deepseek-v4.1-flash to the deepseek client", () => {
    const service = new AIService(
      createConfigService({
        DATABASE_DASHSCOPE_API_KEY: "deepseek-key",
        DATABASE_DASHSCOPE_API_URL: "https://dashscope.example.com/compatible-mode/v1",
      })
    );

    const config = service.getChatConfig("deepseek-v4.1-flash");

    expect(config.provider).toBe("deepseek");
    expect(config.model).toBe("deepseek-v4.1-flash");
  });

  it("falls back to deepseek-v4.1-flash-1017 when the primary model fails", async () => {
    const service = new AIService(
      createConfigService({
        DATABASE_DASHSCOPE_API_KEY: "deepseek-key",
        DATABASE_DASHSCOPE_API_URL: "https://dashscope.example.com/compatible-mode/v1",
      })
    );

    const config = service.getDefaultChatConfig();
    const seen: string[] = [];
    const result = await service.withFallback(config, async cfg => {
      seen.push(cfg.model);
      if (cfg.model === "deepseek-v4.1-flash") throw new Error("model not exist");
      return "ok";
    });

    expect(seen).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017"]);
    expect(result).toBe("ok");
    expect(service.getFallbackChatConfig().model).toBe("deepseek-v4.1-flash-1017");
  });

  it("throws a clear error when deepseek config is missing", () => {
    const service = new AIService(createConfigService({}));

    expect(() => service.getDefaultChatConfig()).toThrow(InternalServerErrorException);
    expect(() => service.getDefaultChatConfig()).toThrow("缺少 AI 配置项: DATABASE_DASHSCOPE_API_KEY");
  });
});
