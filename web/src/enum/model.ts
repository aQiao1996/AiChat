// DeepSeek 模型列表，与后端 chat.controller 支持的 enum 保持一致

enum Model {
  flash = "deepseek-v4.1-flash",
  flash1017 = "deepseek-v4.1-flash-1017",
}

export default Model;
export type TModel = keyof typeof Model;
