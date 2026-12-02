const express = require('express');
const router = express.Router();
const db = require('../db');
const { publicWorker, publicStation } = require('../services/redact');
const {
  clientKey,
  tooManyAttempts,
  recordFailure,
  clearFailures,
  verifyPassword,
  createSession,
  destroySession,
  readSession,
} = require('../services/auth');

async function loadProfile(session) {
  if (session.role === 'worker') {
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [session.subjectId]
    );
    return publicWorker(rows[0]);
  }
  if (session.role === 'station') {
    const [rows] = await db.query(
      'SELECT id, name, addr, address, status, manager, lat, lng FROM stations WHERE id = ?',
      [session.subjectId]
    );
    return publicStation(rows[0]);
  }
  if (session.role === 'enterprise') {
    const [rows] = await db.query('SELECT id, name FROM enterprise_users WHERE id = ?', [session.subjectId]);
    return rows[0] || null;
  }
  return null;
}

router.get('/session', async (req, res) => {
  const session = await readSession(db, req);
  if (!session) {
    return res.status(401).json({ code: 401, success: false, message: '请先登录', msg: '请先登录', error: '请先登录' });
  }
  const profile = await loadProfile(session);
  if (!profile) {
    return res.status(401).json({ code: 401, success: false, message: '请先登录', msg: '请先登录', error: '请先登录' });
  }
  res.json({
    code: 200,
    data: { role: session.role, id: session.subjectId, name: profile.name, profile },
  });
});

router.post('/logout', async (req, res) => {
  await destroySession(db, req, res);
  res.json({ code: 200, message: '已退出', msg: '已退出' });
});

router.post('/enterprise/login', async (req, res) => {
  try {
    const { id, password } = req.body || {};
    if (!id || !password) {
      return res.status(400).json({ code: 400, message: '账号和密码不能为空', msg: '账号和密码不能为空' });
    }
    const key = clientKey(req, 'enterprise', id);
    if (await tooManyAttempts(db, key)) {
      return res.status(429).json({ code: 429, message: '尝试次数过多，请稍后再试', msg: '尝试次数过多，请稍后再试' });
    }
    const [rows] = await db.query('SELECT id, name, password FROM enterprise_users WHERE id = ?', [id]);
    const checked = await verifyPassword(rows[0] && rows[0].password, password);
    if (rows.length === 0 || !checked.ok) {
      await recordFailure(db, key);
      return res.status(401).json({ code: 401, message: '账号或密码错误', msg: '账号或密码错误', error: '账号或密码错误' });
    }
    await clearFailures(db, key);
    await createSession(db, res, { role: 'enterprise', subjectId: rows[0].id });
    res.json({ code: 200, data: { id: rows[0].id, name: rows[0].name }, message: '登录成功', msg: '登录成功' });
  } catch (err) {
    console.error('企业登录失败:', err);
    res.status(500).json({ code: 500, message: '服务器错误', msg: '服务器错误' });
  }
});

module.exports = router;
