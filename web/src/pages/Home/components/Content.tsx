import { Fragment, useEffect, useRef, useState } from "react";
import { Avatar, message, Tooltip } from "antd";
import {
  CopyOutlined,
  DislikeOutlined,
  LikeOutlined,
  ReloadOutlined,
  RobotOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { CopyToClipboard } from "react-copy-to-clipboard";
import AvatarImage from "@/assets/images/avatar.png";
import { useAppSelector } from "@/store";
import MarkdownRenderer from "@/pages/components/MarkdownRenderer";
import ThinkingPanel from "./ThinkingPanel";

interface IContentProps {
  onSend: (message: string) => void;
  onRegenerate: () => void;
}

// 空状态下的示例问题
const exampleQuestions = [
  "介绍一下你自己",
  "帮我写一段产品介绍",
  "解释一下什么是机器学习",
  "给我一些提高工作效率的建议",
];

/** 三点跳动占位：服务端还没吐出第一个 token 时，让界面立刻有“在干活”的反馈 */
const TypingDots = () => (
  <span className="inline-flex items-center gap-4">
    {[0, 1, 2].map(index => (
      <span
        key={index}
        className="w-5 h-5 rounded-full bg-[#c4cad4] animate-bounce"
        style={{ animationDelay: `${index * 0.15}s`, animationDuration: "1s" }}
      />
    ))}
  </span>
);

const Content = ({ onSend, onRegenerate }: IContentProps) => {
  const chatListRef = useRef<HTMLDivElement>(null);
  const { messages, currentAnswer, currentReasoning, isLoading, reasoningTime, deepThink, currentStreamId } =
    useAppSelector(state => state.chat);
  const [messageApi, contextHolder] = message.useMessage();
  // 记录每条消息的反馈状态，以消息 id 为 key，避免下标错位导致状态串位
  const [feedback, setFeedback] = useState<Record<string, "like" | "dislike" | undefined>>({});

  // 是否为新对话空状态（仅有默认欢迎语）
  const isEmpty = messages.length === 1 && messages[0].role === "assistant";
  // 已发出请求但还没有任何输出（等首包阶段）
  const isWaiting = isLoading && !currentReasoning && !currentAnswer;
  // 最后一条助手消息（操作按钮只挂在它下面）
  const lastAssistantIndex = messages.reduce((acc, item, index) => (item.role === "assistant" ? index : acc), -1);

  useEffect(() => {
    if (chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [messages, currentAnswer, currentReasoning, isLoading]);

  /**
   * 处理点赞/点踩反馈
   * @param id - 消息 id
   * @param type - 反馈类型
   * @description 再次点击同一类型则取消反馈
   */
  const handleFeedback = (id: string, type: "like" | "dislike") => {
    setFeedback(prev => ({ ...prev, [id]: prev[id] === type ? undefined : type }));
    messageApi.success("感谢您的反馈");
  };

  return (
    <div className="h-full overflow-y-auto" ref={chatListRef}>
      {contextHolder}
      <div className="mx-auto w-full max-w-820 px-4 pb-16">
        {/* 新对话空状态引导 */}
        {isEmpty && (
          <div className="flex flex-col items-center justify-center min-h-420 pt-60">
            <div className="text-30 font-bold text-color-title mb-10">胖虎</div>
            <div className="text-14 text-color-subtitle mb-36">您身边的智能助手，有什么可以帮您？</div>
            <div className="grid grid-cols-2 gap-12 w-full max-w-600">
              {exampleQuestions.map(question => (
                <div
                  key={question}
                  className="border border-[#eceef2] rounded-12 px-16 py-14 cursor-pointer flex items-center gap-8 text-13 text-color-subtitle transition-all hover:border-[#bcd4ff] hover:bg-[#f7faff] hover:text-[#3f7ce0] hover:shadow-sm"
                  onClick={() => onSend(question)}
                >
                  <RobotOutlined className="text-14" />
                  <span>{question}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 消息列表 */}
        {!isEmpty &&
          messages.map((item, index) => {
            return (
              <Fragment key={item.id ?? index}>
                {item.role === "user" ? (
                  // user
                  <div className="flex justify-end items-start gap-10 mt-20">
                    <div className="max-w-[78%] bg-[#f2f4f7] text-color-title text-14 leading-24 px-14 py-10 rounded-14 rounded-tr-6 whitespace-pre-wrap break-words">
                      {item.content}
                    </div>
                    <Avatar
                      size={28}
                      icon={<UserOutlined className="text-13" />}
                      className="shrink-0 mt-2 !bg-[#e8eaef] !text-[#9aa1ac]"
                    />
                  </div>
                ) : (
                  // assistant
                  <div className="flex items-start gap-10 mt-20">
                    <Avatar size={28} src={AvatarImage} className="shrink-0 mt-2">
                      胖虎
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="text-12 text-color-paragraph mb-4">胖虎</div>
                      {/* 思考（历史消息默认折叠，可点击展开） */}
                      {item.reasoningContent && (
                        <div className="mb-10">
                          <ThinkingPanel
                            content={item.reasoningContent}
                            streaming={false}
                            reasoningTime={item.reasoningTime}
                          />
                        </div>
                      )}
                      <div className="text-14 leading-26 text-color-title break-words">
                        {item.content.trim() ? (
                          <MarkdownRenderer markdown={item.content} />
                        ) : (
                          // 流式中断（刷新/断网）会在库里留下只有思考、没有正文的消息
                          <span className="text-13 text-color-paragraph">回答已中断</span>
                        )}
                      </div>
                      {/* 消息操作 */}
                      {index === lastAssistantIndex && !isLoading && item.id !== "msg-welcome" && (
                        <div className="flex items-center gap-16 mt-8 text-[#a6acb6]">
                          <CopyToClipboard text={item.content} onCopy={() => messageApi.success("复制成功")}>
                            <span className="cursor-pointer hover:!text-[#4096ff] transition-colors">
                              <Tooltip title="复制">
                                <CopyOutlined className="text-13" />
                              </Tooltip>
                            </span>
                          </CopyToClipboard>
                          <Tooltip title="重新生成">
                            <ReloadOutlined
                              className="text-13 cursor-pointer hover:!text-[#4096ff] transition-colors"
                              onClick={onRegenerate}
                            />
                          </Tooltip>
                          <Tooltip title="点赞">
                            <LikeOutlined
                              className={`text-13 cursor-pointer hover:!text-[#4096ff] transition-colors ${
                                feedback[item.id ?? ""] === "like" ? "!text-[#4096ff]" : ""
                              }`}
                              onClick={() => handleFeedback(item.id ?? "", "like")}
                            />
                          </Tooltip>
                          <Tooltip title="点踩">
                            <DislikeOutlined
                              className={`text-13 cursor-pointer hover:!text-[#4096ff] transition-colors ${
                                feedback[item.id ?? ""] === "dislike" ? "!text-[#4096ff]" : ""
                              }`}
                              onClick={() => handleFeedback(item.id ?? "", "dislike")}
                            />
                          </Tooltip>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}

        {/* 当前流式回答：思考 + 正文同属一条助手消息，思考结束自动折叠 */}
        {!isEmpty && (isWaiting || currentReasoning || currentAnswer) && (
          <div className="flex items-start gap-10 mt-20">
            <Avatar size={28} src={AvatarImage} className="shrink-0 mt-2">
              胖虎
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="text-12 text-color-paragraph mb-4">胖虎</div>
              {/* 等首包：三点占位，让发送瞬间就有反馈 */}
              {isWaiting && (
                <div className="flex items-center gap-8 h-28 text-13 text-color-subtitle">
                  <TypingDots />
                  <span>{deepThink ? "正在思考…" : "正在生成回答…"}</span>
                </div>
              )}
              {currentReasoning && (
                <div className={currentAnswer ? "mb-10" : ""}>
                  <ThinkingPanel
                    key={currentStreamId}
                    content={currentReasoning}
                    streaming={isLoading && !currentAnswer}
                    reasoningTime={reasoningTime}
                  />
                </div>
              )}
              {currentAnswer && (
                <div className="text-14 leading-26 text-color-title break-words">
                  <MarkdownRenderer markdown={currentAnswer} />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Content;
