# Enterprise Dispatch Platform · 家政速派

**一个带派单决策、会话和 MySQL 的全栈调度应用。** 客户下单后系统按技能、距离、评分、负荷和路程打分；站长可以改派，工人按同一套规则接单。

A local full-stack dispatch app: order creation, weighted assignment, station override, worker claim, completion and review. Node.js, Express, MySQL.

[界面预览](#screenshots) · [本地运行](#quick-start) · [API 文档](docs/api.md) · [MIT License](LICENSE)

## Screenshots

| 用户下单 | 派单工作台 |
| --- | --- |
| ![用户下单页面](docs/images/customer-live.png) | ![派单工作台](docs/images/dispatch-live.png) |

| 订单列表 | 站点与工人 |
| --- | --- |
| ![订单列表](docs/images/orders-live.png) | ![站点与工人管理](docs/images/stations-live.png) |

## Features

- 订单先保存为待派单，响应返回订单号和查看凭证；自动派单在响应之后运行。
- 同一决策函数服务自动派单、站长推荐和工人待接列表：技能、营业状态、距离、评分、重叠负荷和路程。
- 认领在事务里完成。订单仍是待派单且工人仍符合条件才成功。
- 客户用查看凭证看自己的订单。企业、站长、工人使用 HttpOnly 会话。
- 评价按原评分加真实评价混合写回，一条五星不会直接变成五分。
- 工人休息或预约结束仍未完成时，在途订单退回待派单。

## Quick start

需要 Node.js 18+ 和 MySQL。

```bash
git clone https://github.com/zihanxu330/enterprise-dispatch-platform.git
cd enterprise-dispatch-platform
copy .env.example backend\.env
cd backend
npm ci
npm start
```

在 `backend/.env` 填写数据库账号。首次启动会补齐调度相关字段；如果还没有企业账号，会创建 `admin` 并把密码写入 `ENTERPRISE_PASSWORD`。

页面都从后端打开，不要用文件协议直接打开 HTML：

- 客户下单：http://localhost:3000/client.html
- 企业管理：http://localhost:3000/enterprise.html
- 站长：http://localhost:3000/station.html
- 工人：http://localhost:3000/worker2.html

DeepSeek 只从备注里抽取技能标签，不负责选人。不配置 `DEEPSEEK_API_KEY` 时使用关键词抽取。

### Docker Compose

在仓库根目录把 `.env.example` 复制为 `.env`。Compose 会启动 MySQL，并把库限制在本机容器里。企业端初始账号 `admin`，密码 `dispatch-admin`。

```bash
docker compose up --build
```

## Request flow

```mermaid
flowchart LR
  U[Browser] --> API[Express]
  API --> DB[(MySQL)]
  API --> D[decideDispatch]
  D --> DB
  API -. optional tags .-> L[DeepSeek]
```

状态：`pending → enroute → done`。待派单可以取消。在途订单可以因休息或超时退回 `pending`。

## Development

在 `backend/` 运行：

```bash
npm test
```

决策、回放和评分测试不访问数据库。登录锁定和接口测试会连接 `.env` 里的 MySQL，并在结束时删除自己写入的失败记录和会话。

## Project context

这是一个五人课程团队项目。我负责客户端前端与后端相关实现，项目用于展示业务流程、API 集成与工程实践。

## Scope

- 本地运行，会话保存在 MySQL。登录失败次数也写在数据库里，重启进程不会清掉。
- 路程按直线距离、每小时 30 公里估算，不是道路导航。
- 模型只抽取备注标签。没有客户坐标的订单留给站长，不会编造坐标。

[API reference](docs/api.md) · [Architecture](docs/architecture.md) · [Test cases](docs/test-cases.md)

Licensed under [MIT](LICENSE).
