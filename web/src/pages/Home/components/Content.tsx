import { Fragment, useEffect, useRef, useState } from "react";
import { Avatar, message, Spin, Tooltip } from "antd";
import { CopyOutlined, DislikeOutlined, LikeOutlined, ReloadOutlined, RobotOutlined } from "@ant-design/icons";
import { CopyToClipboard } from "react-copy-to-clipboard";
import AvatarImage from "@/assets/images/avatar.png";
import { useAppSelector } from "@/store";
import MarkdownRenderer from "@/pages/components/MarkdownRenderer";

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

const Content = ({ onSend, onRegenerate }: IContentProps) => {
  const chatListRef = useRef<HTMLDivElement>(null);
  const { messages, currentAnswer, currentReasoning, isLoading, reasoningTime } = useAppSelector(state => state.chat);
  const [messageApi, contextHolder] = message.useMessage();
  // 记录每条消息的反馈状态，以消息 id 为 key，避免下标错位导致状态串位
  const [feedback, setFeedback] = useState<Record<string, "like" | "dislike" | undefined>>({});

  // 是否为新对话空状态（仅有默认欢迎语）
  const isEmpty = messages.length === 1 && messages[0].role === "assistant";

  useEffect(() => {
    if (chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [messages, currentAnswer, currentReasoning]);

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
    <div className="flex flex-col h-full overflow-y-auto" ref={chatListRef}>
      {contextHolder}
      {/* 新对话空状态引导 */}
      {isEmpty && (
        <div className="flex-1 flex flex-col items-center justify-center">
          <div className="text-28 font-bold text-color-title mb-8">胖虎</div>
          <div className="text-16 text-color-subtitle mb-32">您身边的智能助手，有什么可以帮您？</div>
          <div className="grid grid-cols-2 gap-16 w-full max-w-600">
            {exampleQuestions.map(question => (
              <div
                key={question}
                className="border-1 border-e-color rounded-8 p-16 cursor-pointer flex items-center hover:border-primary-color hover:text-primary-color"
                onClick={() => onSend(question)}
              >
                <RobotOutlined className="mr-8" />
                <span className="text-14">{question}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* 消息列表 */}
      {!isEmpty &&
        messages.map((item, index) => {
          return (
            <Fragment key={index}>
              {item.role === "user" ? (
                // user
                <div className={`flex items-center justify-end ${index !== 0 && "mt-8"}`}>
                  <div className="bg-gray-100 p-4 rounded-8 m-4">{item.content}</div>
                  <Avatar style={{ verticalAlign: "middle" }} size="large" className="min-w-40">
                    user
                  </Avatar>
                </div>
              ) : (
                // assistant
                <div className={`flex items-center justify-start ${index !== 0 && "mt-8"}`}>
                  <Avatar style={{ verticalAlign: "middle" }} size="large" src={AvatarImage}>
                    胖虎
                  </Avatar>
                  <div className="flex-1 p-4 m-4">
                    {/* 思考 */}
                    {item.reasoningContent && (
                      <>
                        <span className="bg-gray-100 p-4 rounded-8 text-gray-500">
                          {item.reasoningTime ? `思考中（用时${item.reasoningTime}秒）` : "已深度思考"}
                        </span>
                        <div className="bg-gray-100 p-4 rounded-8 mt-8 text-gray-500">
                          <MarkdownRenderer markdown={item.reasoningContent} />
                        </div>
                      </>
                    )}
                    <MarkdownRenderer markdown={item.content} />
                    {/* 消息操作 */}
                    <div className="flex items-center gap-16 mt-8 text-[#999]">
                      <CopyToClipboard text={item.content} onCopy={() => messageApi.success("复制成功")}>
                        <span className="cursor-pointer hover:!text-[#4096ff]">
                          <Tooltip title="复制">
                            <CopyOutlined />
                          </Tooltip>
                        </span>
                      </CopyToClipboard>
                      {index === messages.length - 1 && !isLoading && (
                        <Tooltip title="重新生成">
                          <ReloadOutlined className="cursor-pointer hover:!text-[#4096ff]" onClick={onRegenerate} />
                        </Tooltip>
                      )}
                      <Tooltip title="点赞">
                        <LikeOutlined
                          className={`cursor-pointer hover:!text-[#4096ff] ${
                            feedback[item.id ?? ""] === "like" ? "!text-[#4096ff]" : ""
                          }`}
                          onClick={() => handleFeedback(item.id ?? "", "like")}
                        />
                      </Tooltip>
                      <Tooltip title="点踩">
                        <DislikeOutlined
                          className={`cursor-pointer hover:!text-[#4096ff] ${
                            feedback[item.id ?? ""] === "dislike" ? "!text-[#4096ff]" : ""
                          }`}
                          onClick={() => handleFeedback(item.id ?? "", "dislike")}
                        />
                      </Tooltip>
                    </div>
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
      {/* 思考中 */}
      {currentReasoning && (
        <div className="flex items-center justify-start mt-8">
          {currentAnswer ? (
            <div className="w-40 h-40"></div>
          ) : (
            <Avatar style={{ verticalAlign: "middle" }} size="large" src={isLoading ? <Spin /> : AvatarImage}>
              胖虎
            </Avatar>
          )}
          <div className="flex-1 p-4 m-4">
            <span className="bg-gray-100 p-4 rounded-8 text-gray-500">
              思考中{isLoading ? "..." : `（用时${reasoningTime}秒）`}
            </span>
            <div className="bg-gray-100 p-4 rounded-8 mt-8 text-gray-500">
              <MarkdownRenderer markdown={currentReasoning} />
            </div>
          </div>
        </div>
      )}
      {/* 回答 */}
      {currentAnswer && (
        <div className="flex items-center justify-start mt-8">
          <Avatar style={{ verticalAlign: "middle" }} size="large" src={isLoading ? <Spin /> : AvatarImage}>
            胖虎
          </Avatar>
          <div className="flex-1 p-4 m-4">
            <MarkdownRenderer markdown={currentAnswer} />
          </div>
        </div>
      )}
    </div>
  );
};

export default Content;
