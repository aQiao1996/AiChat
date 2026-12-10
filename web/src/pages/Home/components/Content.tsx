import { Fragment, useEffect, useRef, useState } from "react";
import { Avatar, message, Tooltip } from "antd";
import {
  CopyOutlined,
  DislikeOutlined,
  DownOutlined,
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

/** 骨架屏最短停留时间（ms）：请求更快返回时也会停留到这个时长，避免一闪而过 */
const SKELETON_MIN_DURATION = 400;

/** 历史消息骨架屏：按真实消息列表的布局占位（用户气泡 + 助手头像与文本行） */
const HistorySkeleton = () => {
  const block = "animate-pulse rounded-8 bg-[#eceef2]";
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">正在加载历史消息…</span>
      {/* 用户提问 */}
      <div className="flex justify-end items-start gap-10 mt-20">
        <div className={`w-240 h-40 ${block} rounded-14 rounded-tr-6`} />
        <div className="w-28 h-28 rounded-full shrink-0 mt-2 bg-[#e8eaef]" />
      </div>
      {/* 助手回答 */}
      <div className="flex items-start gap-10 mt-20">
        <div className="w-28 h-28 rounded-full shrink-0 mt-2 bg-[#e8eaef]" />
        <div className="min-w-0 flex-1">
          <div className={`w-40 h-12 mb-10 ${block}`} />
          <div className={`w-full h-14 mb-10 ${block}`} />
          <div className={`w-full h-14 mb-10 ${block}`} />
          <div className={`w-360 max-w-full h-14 ${block}`} />
        </div>
      </div>
    </div>
  );
};

const Content = ({ onSend, onRegenerate }: IContentProps) => {
  const chatListRef = useRef<HTMLDivElement>(null);
  const {
    messages,
    currentAnswer,
    currentReasoning,
    isLoading,
    reasoningTime,
    reasoningStartAt,
    deepThink,
    currentStreamId,
    historyLoadingChatIds,
    summarizingChatIds,
  } = useAppSelector(state => state.chat);
  const { currentChatId } = useAppSelector(state => state.user);
  const [messageApi, contextHolder] = message.useMessage();
  // 记录每条消息的反馈状态，以消息 id 为 key，避免下标错位导致状态串位
  const [feedback, setFeedback] = useState<Record<string, "like" | "dislike" | undefined>>({});
  // 当前会话的历史消息正在首次加载（无缓存）；此时消息列表只有欢迎语，不能当成新对话空状态
  const isHistoryLoading = currentChatId !== 0 && historyLoadingChatIds.includes(currentChatId);
  // 骨架屏立即显示，不做延迟：延迟期间会先闪一下「新对话」页面。
  // 但一旦显示就至少停留 SKELETON_MIN_DURATION：请求很快返回时骨架屏会一闪而过，观感比不显示更差
  const [skeletonChatId, setSkeletonChatId] = useState(0);
  const skeletonStartAtRef = useRef(0);
  const showSkeleton = skeletonChatId !== 0 && skeletonChatId === currentChatId;

  useEffect(() => {
    if (isHistoryLoading) {
      if (skeletonChatId !== currentChatId) {
        skeletonStartAtRef.current = Date.now();
        setSkeletonChatId(currentChatId);
      }
      return;
    }
    if (skeletonChatId === 0) return;
    // 已经切到别的会话：立即撤掉，不在新会话的内容上盖骨架屏
    if (skeletonChatId !== currentChatId) {
      setSkeletonChatId(0);
      return;
    }
    const remaining = SKELETON_MIN_DURATION - (Date.now() - skeletonStartAtRef.current);
    if (remaining <= 0) {
      setSkeletonChatId(0);
      return;
    }
    const timer = setTimeout(() => setSkeletonChatId(0), remaining);
    return () => clearTimeout(timer);
  }, [isHistoryLoading, currentChatId, skeletonChatId]);

  // 是否为新对话空状态（仅有默认欢迎语，且骨架屏已撤走）
  const isEmpty = !showSkeleton && messages.length === 1 && messages[0].role === "assistant";
  // 已发出请求但还没有任何输出（等首包阶段）
  const isWaiting = isLoading && !currentReasoning && !currentAnswer;
  // 后端正在压缩历史摘要：用明确文案替代通用等待提示
  const isSummarizing = currentChatId !== 0 && summarizingChatIds.includes(currentChatId);
  // 最后一条助手消息（操作按钮只挂在它下面）
  const lastAssistantIndex = messages.reduce((acc, item, index) => (item.role === "assistant" ? index : acc), -1);

  // ===== 贴底跟随：只有用户停在底部附近时，流式输出才带着页面往下走；往上翻看时不再抢占滚动 =====
  // 距底部的判定阈值（px），小于它视为「在底部」
  const STICK_THRESHOLD = 80;
  // 是否跟随到底部（逻辑判断用，避免每次滚动都触发重渲染）
  const stickToBottomRef = useRef(true);
  // 是否显示「回到底部」按钮
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  // 程序设置滚动位置也会触发 scroll 事件，用该标记跳过这一次，避免把自己的滚动误判成用户上滑
  const ignoreScrollEventRef = useRef(false);
  // 程序滚动那一刻的内容总高度，用来区分「内容又长高了」和「用户在同一帧内上滑」
  const programmaticScrollHeightRef = useRef(0);

  const setStickToBottom = (stick: boolean) => {
    stickToBottomRef.current = stick;
    setShowScrollToBottom(!stick);
  };

  const scrollToBottom = () => {
    const el = chatListRef.current;
    if (!el) return;
    // 位置没变化时浏览器不会触发 scroll 事件，标记不能置位，否则会吞掉用户紧接着的滚动
    if (el.scrollTop === el.scrollHeight - el.clientHeight) return;
    ignoreScrollEventRef.current = true;
    programmaticScrollHeightRef.current = el.scrollHeight;
    el.scrollTop = el.scrollHeight;
  };

  /** 用户滚动：在底部附近则恢复跟随，否则停止跟随并显示「回到底部」按钮 */
  const handleScroll = () => {
    const el = chatListRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (ignoreScrollEventRef.current) {
      ignoreScrollEventRef.current = false;
      // 自己的滚动事件：已贴底，或滚动后内容又长高了（随后的 effect 会继续贴底），都不算用户上滑
      if (distanceToBottom <= STICK_THRESHOLD || el.scrollHeight !== programmaticScrollHeightRef.current) return;
    }
    setStickToBottom(distanceToBottom <= STICK_THRESHOLD);
  };

  const handleBackToBottom = () => {
    scrollToBottom();
    setStickToBottom(true);
  };

  // 切换会话：无论之前停在哪里，都回到底部并恢复跟随（需先于下面的滚动 effect 执行）
  useEffect(() => {
    setStickToBottom(true);
  }, [currentChatId]);

  // 上一次渲染时列表末尾的消息标识，用来识别「末尾新出现了一条用户消息」
  const lastMessageKeyRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    // 注意：流式回答完成后才会写入 messages，所以整个输出过程中列表末尾一直是刚发出的提问，
    // 不能只看「末尾是用户消息」，必须看它是不是新出现的，否则每次刷新都会把跟随强行打开
    const lastMessage = messages[messages.length - 1];
    const lastMessageKey = lastMessage?.id ?? (messages.length ? String(messages.length - 1) : undefined);
    // 刚发出的提问 / 重新生成移除了末尾的回答：末尾新出现用户消息，强制回到底部并恢复跟随
    if (lastMessage?.role === "user" && lastMessageKey !== lastMessageKeyRef.current) {
      setStickToBottom(true);
    }
    lastMessageKeyRef.current = lastMessageKey;
    if (!stickToBottomRef.current) return;
    scrollToBottom();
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
    <div className="relative h-full">
      <div className="h-full overflow-y-auto" ref={chatListRef} onScroll={handleScroll}>
        {contextHolder}
        <div className="mx-auto w-full max-w-820 px-4 pb-16">
          {/* 历史消息首次加载中：骨架屏占位 */}
          {showSkeleton && <HistorySkeleton />}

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
  
          {/* 消息列表（骨架屏显示期间不显示占位的欢迎语） */}
          {!isEmpty && !showSkeleton &&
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
          {!isEmpty && !showSkeleton && (isWaiting || currentReasoning || currentAnswer) && (
            <div className="flex items-start gap-10 mt-20">
              <Avatar size={28} src={AvatarImage} className="shrink-0 mt-2">
                胖虎
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="text-12 text-color-paragraph mb-4">胖虎</div>
                {/* 等首包：三点占位，让发送瞬间就有反馈 */}
                {isWaiting && (
                  <div
                    className="flex items-center gap-8 h-28 text-13 text-color-subtitle"
                    role="status"
                    aria-live="polite"
                  >
                    <TypingDots />
                    <span>
                      {isSummarizing
                        ? "正在整理历史对话…"
                        : deepThink
                          ? "正在思考…"
                          : "正在生成回答…"}
                    </span>
                  </div>
                )}
                {currentReasoning && (
                  <div className={currentAnswer ? "mb-10" : ""}>
                    <ThinkingPanel
                      key={currentStreamId}
                      content={currentReasoning}
                      streaming={isLoading && !currentAnswer}
                      reasoningTime={reasoningTime}
                      startAt={reasoningStartAt}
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

      {/* 停止跟随时显示：点击回到底部并恢复跟随 */}
      {showScrollToBottom && (
        <Tooltip title="回到底部" placement="top">
          <button
            type="button"
            onClick={handleBackToBottom}
            className="absolute left-1/2 -translate-x-1/2 bottom-16 w-32 h-32 rounded-full flex items-center justify-center cursor-pointer border border-[#e6e8eb] bg-white shadow-md hover:border-[#c9d2e0] hover:shadow-lg transition-all duration-200"
          >
            <DownOutlined className="text-14 !text-color-subtitle" />
          </button>
        </Tooltip>
      )}
    </div>
  );
};

export default Content;
