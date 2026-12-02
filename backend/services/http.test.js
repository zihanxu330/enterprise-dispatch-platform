const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('../server');
const db = require('../db');
const { ensureDispatchSchema } = require('../schema');

function call(method, path, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const payload = body == null ? null : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload ? {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          } : {}),
          ...(cookie ? { cookie } : {}),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          server.close(() => {
            const text = Buffer.concat(chunks).toString();
            let json = null;
            try { json = JSON.parse(text); } catch (error) { json = null; }
            resolve({ status: res.statusCode, headers: res.headers, json });
          });
        });
      });
      req.on('error', (error) => {
        server.close(() => reject(error));
      });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

test.before(async () => {
  await ensureDispatchSchema(db);
});

test('未登录不能查看订单、回放和工人列表', async () => {
  const orders = await call('GET', '/api/orders');
  const replay = await call('GET', '/api/orders/replay');
  const workers = await call('GET', '/api/workers');
  const ping = await call('GET', '/api/ping');
  assert.equal(orders.status, 401);
  assert.equal(replay.status, 401);
  assert.equal(workers.status, 401);
  assert.equal(ping.status, 200);
});

test('连续八次错误密码后接口拒绝，企业登录后可以看回放', async () => {
  const id = `lk${Date.now().toString(36)}`;
  let last = 0;
  for (let i = 0; i < 8; i += 1) {
    const response = await call('POST', '/api/workers/login', {
      body: { id, password: 'wrong-password' },
    });
    last = response.status;
  }
  assert.equal(last, 401);
  const locked = await call('POST', '/api/workers/login', {
    body: { id, password: 'wrong-password' },
  });
  assert.equal(locked.status, 429);
  await db.query('DELETE FROM login_failures WHERE attempt_key LIKE ?', [`worker|${id}|%`]);

  const login = await call('POST', '/api/enterprise/login', {
    body: {
      id: process.env.ENTERPRISE_USER || 'admin',
      password: process.env.ENTERPRISE_PASSWORD,
    },
  });
  assert.equal(login.status, 200);
  const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
  const replay = await call('GET', '/api/orders/replay', { cookie });
  assert.equal(replay.status, 200);
  assert.equal(typeof replay.json.data.orders, 'number');
  assert.ok(replay.json.data.outcomes);
  const token = decodeURIComponent(cookie.split('=')[1] || '');
  await db.query('DELETE FROM sessions WHERE token = ?', [token]);
});

test.after(async () => {
  await db.pool.end();
});
