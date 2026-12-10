import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { LoginFormPage, ProConfigProvider, ProFormText } from "@ant-design/pro-components";
import { message, Tabs, theme, type TabsProps } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import AvatarImage from "@/assets/images/avatar.png";
import { useAppDispatch } from "@/store";
import { login, setToken } from "@/store/modules/user";
import { useNavigate } from "react-router-dom";
import { GoogleReCaptchaProvider, useGoogleReCaptcha } from "react-google-recaptcha-v3";
import { verifyRecaptchaApi, type ILoginParams } from "@/api/login";

type LoginType = "account";

const items: TabsProps["items"] = [{ key: "account", label: "账号密码登录" }];

/** reCAPTCHA site key：为空时说明未配置，登录流程跳过人机验证（后端 /user/recaptcha 同理未启用） */
const RECAPTCHA_SITE_KEY = import.meta.env.VITE_APP_GOOGLE_RECAPTCHA_SITE_KEY;
const recaptchaEnabled = Boolean(RECAPTCHA_SITE_KEY && String(RECAPTCHA_SITE_KEY).trim());

const Page = () => {
  const [loginType, setLoginType] = useState<LoginType>("account");
  const { token } = theme.useToken();
  const [messageApi, contextHolder] = message.useMessage();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { executeRecaptcha } = useGoogleReCaptcha();

  // executeRecaptcha 要等谷歌脚本 ready 后才由 Provider 注入，用 ref 保存最新值以便轮询等待
  const executeRef = useRef(executeRecaptcha);
  executeRef.current = executeRecaptcha;

  // 仅在登录页显示 reCAPTCHA 徽章
  useEffect(() => {
    document.body.classList.add("recaptcha-page");
    return () => document.body.classList.remove("recaptcha-page");
  }, []);

  /**
   * 处理 reCAPTCHA 验证
   * @returns 验证结果
   * @throws 当验证失败时抛出错误信息
   * @description 调用 reCAPTCHA 进行验证，成功后返回 true，失败则返回 false
   *              未配置 site key 时直接放行，避免登录按钮点击后无任何反馈
   */
  const handleReCaptchaVerify = useCallback(async () => {
    if (!recaptchaEnabled) return true;
    // 首次进入页面时脚本可能还在加载，先轮询等待就绪（dev 环境尤其明显）
    const startTime = Date.now();
    while (!executeRef.current && Date.now() - startTime < 5000) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const execute = executeRef.current;
    if (!execute) {
      console.warn("reCAPTCHA 未加载完成");
      messageApi.error("人机验证脚本未加载，请刷新页面或检查网络后重试");
      return false;
    }
    try {
      // 调用 reCAPTCHA 获取 token
      const captchaToken = await execute("login"); // "login" 是 action 名称（自定义）
      await verifyRecaptchaApi(captchaToken, "login");
      return true;
    } catch (error) {
      console.error("reCAPTCHA 验证失败", error);
      messageApi.error("reCAPTCHA 验证失败，请重试");
      return false;
    }
  }, [messageApi]);

  /**
   * 处理登录表单提交
   * @param values 登录表单参数
   * @throws 当登录失败时抛出错误信息
   * @description 执行登录操作，成功后设置token并跳转到首页，失败则显示错误信息
   */
  const onFinish = async (values: ILoginParams) => {
    try {
      const isVerified = await handleReCaptchaVerify();
      if (!isVerified) return;
      const { data } = await dispatch(login(values)).unwrap();
      dispatch(setToken(data.token));
      messageApi.success("登录成功");
      setTimeout(() => {
        navigate("/home");
      }, 1000);
    } catch (error: any) {
      // 登录接口失败时给出可见反馈，避免按钮"点了没反应"
      console.error("登录失败", error);
      messageApi.error(error?.message || "登录失败，请稍后重试");
    }
  };

  return (
    <>
      {contextHolder}
      <div style={{ backgroundColor: "white", height: "100vh" }}>
        <LoginFormPage
          backgroundImageUrl="https://mdn.alipayobjects.com/huamei_gcee1x/afts/img/A*y0ZTS6WLwvgAAAAAAAAAAAAADml6AQ/fmt.webp"
          backgroundVideoUrl="https://gw.alipayobjects.com/v/huamei_gcee1x/afts/video/jXRBRK_VAwoAAAAAAAAAAAAAK4eUAQBr"
          logo={AvatarImage}
          title="胖虎"
          containerStyle={{ backgroundColor: "rgba(0, 0, 0,0.65)", backdropFilter: "blur(4px)" }}
          initialValues={{ username: "panghu", password: "panghu666" }}
          onFinish={onFinish}
        >
          {/*  */}
          <Tabs
            centered
            items={items}
            activeKey={loginType}
            onChange={activeKey => setLoginType(activeKey as LoginType)}
          ></Tabs>
          {/*  */}
          {loginType === "account" && (
            <>
              <ProFormText
                name="username"
                fieldProps={{
                  size: "large",
                  prefix: <UserOutlined style={{ color: token.colorText }} className={"prefixIcon"} />,
                }}
                placeholder={"请输入用户名"}
                rules={[{ required: true, message: "请输入用户名!" }]}
              />
              <ProFormText.Password
                name="password"
                fieldProps={{
                  size: "large",
                  prefix: <LockOutlined style={{ color: token.colorText }} className={"prefixIcon"} />,
                }}
                placeholder={"请输入密码"}
                rules={[{ required: true, message: "请输入密码！" }]}
              />
            </>
          )}
        </LoginFormPage>
      </div>
    </>
  );
};

export default () => {
  // 未配置 site key 时不挂载 GoogleReCaptchaProvider（否则会打印 "recaptcha key not provided" 警告）
  if (!recaptchaEnabled) {
    return (
      <ProConfigProvider dark>
        <Page />
      </ProConfigProvider>
    );
  }
  return (
    <ProConfigProvider dark>
      {/* 谷歌人机验证 v3 */}
      <GoogleReCaptchaProvider
        reCaptchaKey={RECAPTCHA_SITE_KEY}
        scriptProps={{
          async: true, // 异步加载
          defer: true, // 延迟加载
          appendTo: "head", // 加载到 head 标签中
        }}
        useRecaptchaNet={true} // 国内谷歌验证 不开的话会去访问谷歌的 verify
        language="zh-CN" // 语言
      >
        <Page />
      </GoogleReCaptchaProvider>
    </ProConfigProvider>
  );
};
