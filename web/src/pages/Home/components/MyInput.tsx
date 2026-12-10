import { Input, Tooltip, message } from "antd";
import { useImperativeHandle, useRef, useState } from "react";
import { useAppDispatch, useAppSelector } from "@/store";
import { setDeepThink, setLoading } from "@/store/modules/chat";
import { ArrowUpOutlined, BulbOutlined } from "@ant-design/icons";
import { ModelSelect } from "./ModelSelect";
import type { IMyInputChildMethods, TState } from "..";

const { TextArea } = Input;

interface IMyInputProps {
  sendMessage: (message: string) => void;
  /** 停止当前会话的流式回答 */
  stopAnswer: () => void;
  ref: React.Ref<IMyInputChildMethods>;
}

/**
 * 发送 / 停止按钮
 * @description 统一 32px 圆形点击热区：有内容时主色实心，无内容时禁用；回答中变为停止按钮
 */
const SendButton = ({
  state,
  value,
  handleStopAnswer,
  handleSend,
}: {
  state: TState;
  value: string;
  handleStopAnswer: () => void;
  handleSend: () => void;
}) => {
  const canSend = !!value.trim() && state === "default";
  const base = "w-32 h-32 rounded-full flex items-center justify-center transition-all duration-200 shrink-0";

  if (state === "answering") {
    return (
      <Tooltip title="停止回答">
        <button
          type="button"
          onClick={handleStopAnswer}
          className={`${base} cursor-pointer border border-[#e6e8eb] bg-white hover:border-[#c9d2e0] hover:shadow-sm`}
        >
          <span className="w-10 h-10 rounded-3 bg-[#4096ff]" />
        </button>
      </Tooltip>
    );
  }

  if (state === "loading") {
    return (
      <Tooltip title="正在生成回答">
        <div className={`${base} bg-[#eef4ff] cursor-default`}>
          <span className="w-14 h-14 rounded-full border-2 border-[#bcd4ff] border-t-[#4096ff] animate-spin" />
        </div>
      </Tooltip>
    );
  }

  return (
    <Tooltip title={canSend ? "发送（Enter）" : "请输入问题"}>
      <button
        type="button"
        onClick={handleSend}
        disabled={!canSend}
        className={`${base} ${
          canSend
            ? "bg-[#4096ff] cursor-pointer hover:bg-[#2f80e8] hover:shadow-[0_4px_12px_rgba(64,150,255,0.28)] active:scale-95"
            : "bg-[#f2f3f5] cursor-not-allowed"
        }`}
      >
        <ArrowUpOutlined className={`text-15 ${canSend ? "!text-white" : "!text-[#c2c7cf]"}`} />
      </button>
    </Tooltip>
  );
};

/**
 * 深度思考开关
 * @description 与模型选择同排的文字型开关：关闭时灰色、开启时主题蓝浅底，hover 变主题蓝
 */
const DeepThinkToggle = () => {
  const { deepThink, isLoading } = useAppSelector(state => state.chat);
  const dispatch = useAppDispatch();

  return (
    <Tooltip title={deepThink ? "已开启深度思考：先推理再作答，速度较慢" : "已关闭深度思考：直接作答，速度更快"}>
      <button
        type="button"
        onClick={() => dispatch(setDeepThink(!deepThink))}
        disabled={isLoading}
        className={`inline-flex items-center gap-6 h-28 px-8 rounded-8 text-14 transition-colors duration-200 ${
          isLoading ? "cursor-not-allowed opacity-60" : "cursor-pointer"
        } ${
          deepThink
            ? "!text-[#4096ff] bg-[#eef4ff] hover:bg-[#e3edff]"
            : "!text-color-subtitle hover:!text-[#4096ff] hover:bg-[#f7f8fa]"
        }`}
      >
        <BulbOutlined className="text-14" />
        <span>深度思考</span>
      </button>
    </Tooltip>
  );
};

const MyInput = ({ sendMessage, stopAnswer, ref }: IMyInputProps) => {
  const [value, setValue] = useState(""); // 输入框的值
  const dispatch = useAppDispatch();
  const { isLoading, currentReasoning, currentAnswer } = useAppSelector(state => state.chat);
  // 发送按钮状态直接由 store 派生（不再用组件内部 state 同步），保证切换会话后按钮与
  // 「当前会话是否在回答」始终一致：等待首包显示转圈，已有输出显示停止按钮。
  const sendBtnState: TState = isLoading ? (currentReasoning || currentAnswer ? "answering" : "loading") : "default";
  const [messageApi, contextHolder] = message.useMessage();
  const isComposing = useRef(false); // 是否正在输入

  // 暴露方法
  useImperativeHandle(ref, () => ({ setInputValue: setValue }));

  /**
   * 触发发送
   * @description 清空输入，剩余状态切换与失败回滚逻辑由父组件的 sendMessage 负责
   */
  const handleSend = () => {
    const content = value.trim();
    if (!content || ["loading", "answering"].includes(sendBtnState)) return;
    setValue("");
    sendMessage(content);
  };

  /**
   * 处理文本输入框的确认事件
   * @param event - 键盘事件对象
   * @description Enter 发送、Shift+Enter 换行；输入法组合输入期间不触发发送
   */
  const handleConfirm = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing.current) return;
    if (!event.shiftKey && event.code === "Enter") {
      event.preventDefault();
      if (["loading", "answering"].includes(sendBtnState)) {
        messageApi.error("回答输出中，请稍等");
        return;
      }
      handleSend();
      return;
    }
    if (event.code !== "Enter") return;
    // Shift+Enter 换行：手动插入并按光标位置定位
    event.preventDefault();
    const target = event.target as HTMLTextAreaElement;
    const startIdx = target.selectionStart ?? value.length;
    const endIdx = target.selectionEnd ?? value.length;
    const next = value.slice(0, startIdx) + "\n" + value.slice(endIdx);
    setValue(next);
    setTimeout(() => {
      target.selectionStart = startIdx + 1;
      target.selectionEnd = startIdx + 1;
    }, 0);
  };

  // 停止回答
  const handleStopAnswer = () => {
    dispatch(setLoading(false));
    // 关闭当前会话的流式连接
    stopAnswer();
  };

  return (
    <>
      {contextHolder}
      <div className="rounded-14 border border-[#e6e8eb] bg-white px-12 pt-10 pb-8 transition-all duration-200 focus-within:border-[#9dc2ff] focus-within:shadow-[0_0_0_3px_rgba(64,150,255,0.10)]">
        <TextArea
          autoSize={{ minRows: 2, maxRows: 6 }}
          placeholder="有问题，尽管问，Shift + Enter 换行"
          className="!border-none !shadow-none !bg-transparent !px-2 !py-4 !text-14 !leading-23 !resize-none"
          value={value}
          onChange={e => setValue(e.target.value)}
          onPressEnter={handleConfirm}
          onCompositionStart={() => (isComposing.current = true)}
          onCompositionEnd={() => (isComposing.current = false)}
        />
        <div className="flex items-center justify-between mt-6">
          <div className="flex items-center gap-8">
            <ModelSelect />
            <DeepThinkToggle />
          </div>
          <SendButton state={sendBtnState} value={value} handleStopAnswer={handleStopAnswer} handleSend={handleSend} />
        </div>
      </div>
    </>
  );
};

export default MyInput;
