import { Suspense, useState } from "react";
import { Outlet } from "react-router-dom";
import { Layout, theme } from "antd";
import Navbar from "./components/Navbar";
import MyHeader from "./components/MyHeader";
import AuthComponent from "../components/AuthComponent"; // 鉴权组件

const { Header, Sider, Content } = Layout;

const LayoutPage = () => {
  const { token } = theme.useToken();
  const { colorBgContainer, borderRadiusLG } = token;
  const [collapsed, setCollapsed] = useState(false);

  return (
    <AuthComponent>
      <Layout className="h-screen">
        <Sider
          width="20%"
          collapsedWidth={80}
          collapsed={collapsed}
          style={{ background: colorBgContainer, marginRight: "24px" }}
        >
          {/*  */}
          {/* 侧栏品牌与历史列表；展开/收起按钮已移到 Header 左上角 */}
          <Navbar collapsed={collapsed} />
        </Sider>
        <Layout>
          <Header style={{ background: colorBgContainer }} className="!px-24">
            <MyHeader collapsed={collapsed} onToggle={() => setCollapsed(prev => !prev)} />
          </Header>
          <Content style={{ background: colorBgContainer, margin: "24px 24px 0 0", borderRadius: borderRadiusLG }}>
            {/* 二级路由出口 */}
            <Suspense fallback={<div>Loading...</div>}>
              <Outlet />
            </Suspense>
          </Content>
        </Layout>
      </Layout>
    </AuthComponent>
  );
};

export default LayoutPage;
