export interface IMessage {
  id?: string; // 消息唯一标识，用于前端关联点赞/点踩状态
  role: "user" | "assistant";
  content: string; // 消息结果
  reasoningContent?: string; // 思考内容
  reasoningTime?: number | string; // 思考用时
}
export type IModel = "deepseek-v4.1-flash-1017" | "kimi-k3.1-pro" | "glm-5.4" | undefined;
