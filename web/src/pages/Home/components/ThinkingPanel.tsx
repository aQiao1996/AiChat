import { useEffect, useRef, useState } from "react";
import { BulbOutlined, DownOutlined } from "@ant-design/icons";
import MarkdownRenderer from "@/pages/components/MarkdownRenderer";

interface IThinkingPanelProps {
  /** 思考内容（流式时为增量拼接后的全文） */
  content: string;
  /** 是否仍在思考中（首条 answer 到达后置 false） */
  streaming: boolean;
  /** 思考总耗时（秒），流式结束由父组件给出 */
  reasoningTime?: number | string;
  /** 思考开始的时间戳（performance.now()）；传入后计时从此刻起算，组件重新挂载（如切换会话再切回）也不会归零 */
  startAt?: number;
  /** 初始是否展开，历史消息默认折叠 */
  defaultOpen?: boolean;
}

/**
 * 深度思考面板
 * @description
 * - 思考中：展开，标题实时计时，内容区内部滚动贴底
 * - 思考结束：自动折叠为一行「已深度思考（用时 x 秒）」，点击可再次展开/收起
 * - 折叠/展开使用 grid-template-rows 过渡，避免 max-height 猜高度
 */
const ThinkingPanel = ({ content, streaming, reasoningTime, startAt, defaultOpen = false }: IThinkingPanelProps) => {
  const [open, setOpen] = useState(streaming || defaultOpen);
  const [elapsed, setElapsed] = useState(() => (startAt ? (performance.now() - startAt) / 1000 : 0));
  const bodyRef = useRef<HTMLDivElement>(null);

  // 思考中实时计时；思考结束后停止，显示最终耗时
  useEffect(() => {
    if (!streaming) return;
    // 有开始时间戳则从那一刻起算（切换会话再切回时计时延续，不重置）
    const start = startAt ?? performance.now();
    const tick = () => setElapsed(Math.round((performance.now() - start) / 100) / 10);
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [streaming, startAt]);

  // 思考结束自动折叠（带过渡），重新开始思考则展开
  useEffect(() => {
    setOpen(streaming);
  }, [streaming]);

  // 流式输出时内容贴底滚动，只跟随内部容器，不带动整页
  useEffect(() => {
    if (streaming && open && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [content, streaming, open]);

  const timeText = streaming ? `${elapsed.toFixed(1)}s` : reasoningTime ? `${reasoningTime}s` : "";
  const title = streaming ? "深度思考中" : "已深度思考";

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        className={`inline-flex items-center gap-6 h-28 pl-8 pr-10 rounded-full border text-12 transition-all duration-200 cursor-pointer ${
          streaming
            ? "border-[#cfe0ff] bg-[#f2f7ff] text-[#3f7ce0]"
            : "border-[#e6e8eb] bg-[#f7f8fa] text-color-subtitle hover:border-[#cfd6e0] hover:text-color-title"
        }`}
        aria-expanded={open}
      >
        <BulbOutlined className={`text-13 ${streaming ? "animate-pulse" : ""}`} />
        <span className="font-medium">{title}</span>
        {timeText && <span className={streaming ? "text-[#7fa8ea]" : "text-color-paragraph"}>{timeText}</span>}
        <DownOutlined
          className="text-10 text-color-paragraph transition-transform duration-300"
          style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)" }}
        />
      </button>

      {/* 折叠动画：0fr -> 1fr */}
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden">
          <div
            ref={bodyRef}
            className={`mt-8 max-h-320 overflow-y-auto rounded-10 border border-[#eef0f3] bg-[#fafbfc] px-14 py-12 text-13 leading-22 text-[#7b828d] transition-opacity duration-300 ${
              open ? "opacity-100" : "opacity-0"
            }`}
          >
            <MarkdownRenderer markdown={content} />
          </div>
        </div>
      </div>
    </div>
  );
};

export default ThinkingPanel;
