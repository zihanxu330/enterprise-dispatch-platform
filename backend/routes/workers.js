const express = require('express');
const router = express.Router();
const db = require('../db');
const bcrypt = require('bcryptjs');
const { publicWorker, publicOrder } = require('../services/redact');
const { decideDispatch, extractNoteTags } = require('../services/dispatch');
const { loadDispatchSnapshot } = require('../services/snapshot');
const { noteTagsForOrder } = require('../services/decisions');
const { ClaimError, claimOrder, releaseWorkerEnroute } = require('../services/claim');
const { recordResult } = require('../services/decisions');
const {
  clientKey,
  tooManyAttempts,
  recordFailure,
  clearFailures,
  verifyPassword,
  createSession,
  demand,
  deny,
} = require('../services/auth');

function fail(res, status, message) {
  res.status(status).json({ success: false, code: status, message, msg: message, error: message });
}

router.post('/login', async (req, res) => {
  try {
    const { id, password } = req.body || {};
    if (!id || !password) return fail(res, 400, '工号和密码不能为空');

    const key = clientKey(req, 'worker', id);
    if (await tooManyAttempts(db, key)) return fail(res, 429, '尝试次数过多，请稍后再试');

    const [rows] = await db.query('SELECT * FROM workers WHERE id = ?', [id]);
    const checked = await verifyPassword(rows[0] && rows[0].password, password);
    if (rows.length === 0 || !checked.ok) {
      await recordFailure(db, key);
      return fail(res, 401, '账号或密码错误');
    }
    if (checked.upgrade) {
      const newHash = await bcrypt.hash(password, 10);
      await db.query('UPDATE workers SET password = ? WHERE id = ?', [newHash, rows[0].id]);
    }
    await clearFailures(db, key);
    await createSession(db, res, { role: 'worker', subjectId: rows[0].id });
    res.json({ success: true, code: 200, data: publicWorker(rows[0]), message: '登录成功' });
  } catch (err) {
    console.error('登录失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.get('/', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  try {
    let sql = 'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers';
    const params = [];
    if (session.role === 'station') {
      sql += ' WHERE station_id = ?';
      params.push(session.subjectId);
    } else if (session.role === 'worker') {
      sql += ' WHERE id = ?';
      params.push(session.subjectId);
    } else if (req.query.stationId) {
      sql += ' WHERE station_id = ?';
      params.push(req.query.stationId);
    }
    const [rows] = await db.query(sql, params);
    const withPhone = session.role !== 'worker';
    res.json({
      success: true,
      data: rows.map((row) => publicWorker(row, { withPhone: withPhone || row.id === session.subjectId })),
    });
  } catch (err) {
    console.error('获取工人列表失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.post('/', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { id, name, phone, station_id, status = 'available', skill, rating, password } = req.body || {};
    if (!id || !/^[A-Za-z0-9_-]{2,32}$/.test(id)) return fail(res, 400, '工号需为 2 到 32 位字母或数字');
    if (!name) return fail(res, 400, '姓名不能为空');
    if (!password || String(password).length < 6) return fail(res, 400, '密码至少 6 位');
    if (session.role === 'station' && station_id !== session.subjectId) return deny(res);
    if (!['available', 'rest'].includes(status)) return fail(res, 400, '状态仅支持 available / rest');

    const [exist] = await db.query('SELECT id FROM workers WHERE id = ?', [id]);
    if (exist.length > 0) return fail(res, 400, '工号已存在');

    const hashedPassword = await bcrypt.hash(String(password), 10);
    await db.query(
      `INSERT INTO workers (id, name, phone, station_id, status, skill, rating, rating_prior, password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, phone || '', station_id, status, skill || '', rating || 5, rating || 5, hashedPassword]
    );
    const [created] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [id]
    );
    res.json({ success: true, data: publicWorker(created[0]), message: '工人创建成功' });
  } catch (err) {
    console.error('新增工人失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.get('/:id/orders', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  try {
    const { id } = req.params;
    const [exist] = await db.query('SELECT id, station_id FROM workers WHERE id = ?', [id]);
    if (exist.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'worker' && session.subjectId !== id) return deny(res);
    if (session.role === 'station' && exist[0].station_id !== session.subjectId) return deny(res);

    const [rows] = await db.query(
      `SELECT o.*, s.name as station_name
       FROM orders o
       LEFT JOIN stations s ON o.station_id = s.id
       WHERE o.worker_id = ?
       ORDER BY o.created_at IS NULL, o.created_at DESC`,
      [id]
    );
    res.json({ success: true, data: rows.map(publicOrder) });
  } catch (err) {
    console.error('获取工人订单失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.get('/:id/pending-orders', async (req, res) => {
  const session = await demand(db, req, res, ['worker', 'station', 'enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const [worker] = await db.query('SELECT station_id FROM workers WHERE id = ?', [id]);
    if (worker.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'worker' && session.subjectId !== id) return deny(res);
    if (session.role === 'station' && worker[0].station_id !== session.subjectId) return deny(res);

    const stationId = worker[0].station_id;
    const [rows] = await db.query(
      `SELECT o.*, s.name as station_name
       FROM orders o
       LEFT JOIN stations s ON o.station_id = s.id
       WHERE o.status = 'pending'
         AND (o.worker_id IS NULL OR o.worker_id = '')
         AND o.station_id = ?
       ORDER BY o.created_at IS NULL, o.created_at ASC`,
      [stationId]
    );
    const snapshot = await loadDispatchSnapshot(db);
    const ranked = [];
    for (const order of rows) {
      const stored = await noteTagsForOrder(db, order);
      const decision = decideDispatch(
        {
          type: order.type_key,
          lat: order.lat,
          lng: order.lng,
          date: order.date_str,
          time: order.time_slot,
          noteTags: stored == null ? extractNoteTags(order.note) : stored,
        },
        snapshot,
        { mode: order.lat == null ? 'advise' : 'auto' }
      );
      const mine = (decision.candidates || []).find((item) => item.workerId === id);
      if (!mine) continue;
      ranked.push({
        ...publicOrder(order),
        score: mine.score,
        dispatch_reason: mine.reason,
        recommended: decision.workerId === id,
      });
    }
    ranked.sort((a, b) => {
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
      return (b.score || 0) - (a.score || 0);
    });
    res.json({ success: true, code: 200, data: ranked });
  } catch (err) {
    console.error('获取待接单订单失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.put('/:id/status', async (req, res) => {
  const session = await demand(db, req, res, ['worker', 'station', 'enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    if (!['available', 'rest'].includes(status)) return fail(res, 400, '状态仅支持 available / rest');

    const [exist] = await db.query('SELECT id, station_id FROM workers WHERE id = ?', [id]);
    if (exist.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'worker' && session.subjectId !== id) return deny(res);
    if (session.role === 'station' && exist[0].station_id !== session.subjectId) return deny(res);

    await db.query('UPDATE workers SET status = ? WHERE id = ?', [status, id]);
    if (status === 'rest') {
      const released = await releaseWorkerEnroute(db, id, '工人休息，订单退回重派');
      for (const orderId of released) {
        await recordResult(db, orderId, { result_status: 'released' });
      }
    }
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [id]
    );
    res.json({ success: true, data: publicWorker(rows[0]), message: '状态更新成功' });
  } catch (err) {
    console.error('更新状态失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.post('/:workerId/accept/:orderId', async (req, res) => {
  const session = await demand(db, req, res, ['worker']);
  if (!session) return;
  const { workerId, orderId } = req.params;
  if (session.subjectId !== workerId) return deny(res);
  try {
    const [orderRows] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (orderRows.length === 0) return fail(res, 404, '订单不存在');
    const snapshot = await loadDispatchSnapshot(db);
    const stored = await noteTagsForOrder(db, orderRows[0]);
    const result = await claimOrder(db, snapshot, {
      order: orderRows[0],
      workerId,
      reason: '工人接单',
      auto: false,
      noteTags: stored == null ? extractNoteTags(orderRows[0].note) : stored,
    });
    res.json({ success: true, data: result, message: '接单成功' });
  } catch (err) {
    if (err instanceof ClaimError) return fail(res, err.status, err.message);
    console.error('接单失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.get('/:id', async (req, res) => {
  const session = await demand(db, req, res, ['worker', 'station', 'enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [id]
    );
    if (rows.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'worker' && session.subjectId !== id) return deny(res);
    if (session.role === 'station' && rows[0].station_id !== session.subjectId) return deny(res);
    const withPhone = session.role !== 'worker' || session.subjectId === id;
    res.json({ success: true, data: publicWorker(rows[0], { withPhone }) });
  } catch (err) {
    console.error('获取工人详情失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.put('/:id', async (req, res) => {
  const session = await demand(db, req, res, ['station', 'enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const { name, phone, station_id, skill, rating } = req.body || {};
    const [exist] = await db.query('SELECT id, station_id, rating FROM workers WHERE id = ?', [id]);
    if (exist.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'station' && exist[0].station_id !== session.subjectId) return deny(res);
    if (session.role === 'station' && station_id && station_id !== session.subjectId) return deny(res);

    const ratingChanged = Number(rating) !== Number(exist[0].rating);
    await db.query(
      `UPDATE workers SET name = ?, phone = ?, station_id = ?, skill = ?, rating = ?${ratingChanged ? ', rating_prior = ?' : ''} WHERE id = ?`,
      ratingChanged
        ? [name, phone, station_id || exist[0].station_id, skill, rating, rating, id]
        : [name, phone, station_id || exist[0].station_id, skill, rating, id]
    );
    const [updated] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [id]
    );
    res.json({ success: true, data: publicWorker(updated[0]), message: '工人信息更新成功' });
  } catch (err) {
    console.error('更新工人失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.delete('/:id', async (req, res) => {
  const session = await demand(db, req, res, ['station', 'enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const [exist] = await db.query('SELECT id, station_id FROM workers WHERE id = ?', [id]);
    if (exist.length === 0) return fail(res, 404, '工人不存在');
    if (session.role === 'station' && exist[0].station_id !== session.subjectId) return deny(res);
    await db.query('DELETE FROM workers WHERE id = ?', [id]);
    res.json({ success: true, message: '工人删除成功' });
  } catch (err) {
    console.error('删除工人失败:', err);
    fail(res, 500, '服务器错误');
  }
});

module.exports = router;
