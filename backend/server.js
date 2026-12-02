require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
}));
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: true, limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.static(path.join(__dirname, '../frontend')));

const stationRouter = require('./routes/stations');
const orderRouter = require('./routes/orders');
const configRouter = require('./routes/config');
const workerRouter = require('./routes/workers');
const sessionRouter = require('./routes/session');

app.use('/api/stations', stationRouter);
app.use('/api/orders', orderRouter);
app.use('/api/config', configRouter);
app.use('/api/workers', workerRouter);
app.use('/api', sessionRouter);

app.get('/api/ping', (req, res) => {
  res.json({ status: 'ok', message: 'Server is running' });
});

const { ensureDispatchSchema } = require('./schema');
const db = require('./db');

function start() {
  return ensureDispatchSchema(db).then(() => {
  app.listen(PORT, async () => {
    console.log(`家政速派后端已启动：http://localhost:${PORT}`);
    try {
      await db.query('SELECT 1');
      console.log('MySQL 数据库连接正常');
    } catch (err) {
      console.error('MySQL 数据库连接失败：', err.message);
    }
    const retry = () => orderRouter.retryPending().catch((err) => {
      console.error('待派单重试失败：', err.message);
    });
    setTimeout(retry, 15000);
    setInterval(retry, 2 * 60 * 1000);
  });
  }).catch((err) => {
    console.error('调度字段初始化失败：', err.message);
    process.exit(1);
  });
}

if (require.main === module) start();

module.exports = { app, start };
