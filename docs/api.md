# API Reference

Base URL: `http://localhost:3000`

浏览器页面请带上会话 Cookie。客户查看自己的订单时使用下单返回的 `viewToken`，不使用会话。

## Overview

| Method | Path | Who | Description |
| --- | --- | --- | --- |
| GET | /api/ping | public | Health check |
| GET | /api/config | public | Prices and service names |
| GET | /api/stations/nearest | public | Nearest stations, without phone or password |
| POST | /api/orders | public | Create a pending order and a view token |
| POST | /api/orders/mine | view token | List this browser's orders |
| GET | /api/orders | session | Enterprise sees all; station and worker see their own |
| GET | /api/orders/replay | enterprise | Compare rules on orders that have customer coordinates |
| GET | /api/orders/:id/recommend | station, enterprise | Rank eligible workers |
| PUT | /api/orders/:id/dispatch | session | Claim or manually assign |
| PUT | /api/orders/:id/complete | assigned worker, station, enterprise | Finish an enroute order |
| PUT | /api/orders/:id/review | view token | Rate a done order once |
| DELETE | /api/orders/:id | view token, station, enterprise | Cancel a pending order |
| POST | /api/workers/login | public | Worker session |
| POST | /api/stations/login | public | Station session |
| POST | /api/enterprise/login | public | Enterprise session |
| POST | /api/logout | session | Clear the session cookie |
| GET | /api/session | session | Current role |

Errors use HTTP status with `error`, `message`, and `msg`. Login failures share one message: `账号或密码错误`. Eight failures for the same role, id and address within 15 minutes return 429.

## POST /api/orders

Phone and address are required. Coordinates are sent only when the client has them. Missing coordinates stay pending for the station manager.

**Response 201** includes the order id and `viewToken`. Auto dispatch runs after this response.
