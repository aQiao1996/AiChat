// 百炼模型列表，与后端 ai.service 的 BAILIAN_MODELS 保持一致

enum Model {
  flash1017 = "deepseek-v4.1-flash-1017",
  kimi = "kimi-k3.1-pro",
  glm = "glm-5.4",
}

export default Model;
export type TModel = keyof typeof Model;
