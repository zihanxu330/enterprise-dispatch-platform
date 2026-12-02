const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { priceMap, typeNames } = require('../data/seed');
const db = require('../db');
const { decideDispatch, extractNoteTags, scheduleEndsAt } = require('../services/dispatch');
const { extractModelTags } = require('../services/note_model');
const { loadDispatchSnapshot } = require('../services/snapshot');
const { ClaimError, claimOrder, completeOrder, cancelOrder, releaseOverdue } = require('../services/claim');
const { saveDecision, noteTagsForOrder, recordResult, summarizeOutcomes } = require('../services/decisions');
const { replay, compareOverrides } = require('../services/replay');
const { refreshWorkerRating } = require('../services/rating');
const { demand, deny, readSession } = require('../services/auth');
const { publicOrder } = require('../services/redact');

function fail(res, status, message) {
  res.status(status).json({ code: status, error: message, message, msg: message });
}

function sendClaimError(res, error) {
  if (error instanceof ClaimError) return fail(res, error.status, error.message);
  console.error(error);
  return fail(res, 500, '操作失败');
}

const ORDER_LIST = `SELECT o.*, w.name AS worker_name, w.rating AS worker_rating, s.name AS station_name
  FROM orders o
  LEFT JOIN workers w ON o.worker_id = w.id
  LEFT JOIN stations s ON o.station_id = s.id`;

router.post('/mine', async (req, res) => {
  try {
    const tokens = Array.isArray(req.body && req.body.tokens)
      ? req.body.tokens.map((item) => String(item || '')).filter(Boolean).slice(0, 30)
      : [];
    if (tokens.length === 0) return res.json({ code: 200, data: [] });
    const marks = tokens.map(() => '?').join(',');
    const [rows] = await db.query(
      `${ORDER_LIST} WHERE o.view_token IN (${marks}) ORDER BY o.created_at DESC, o.id DESC`,
      tokens
    );
    res.json({ code: 200, data: rows.map(publicOrder) });
  } catch (err) {
    console.error('按查看码查询失败:', err);
    fail(res, 500, '查询失败');
  }
});

router.get('/replay', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise']);
  if (!session) return;
  try {
    const [orders] = await db.query(
      `SELECT id, type_key, note, date_str, time_slot, lat, lng, worker_id, ai_dispatch
       FROM orders
       WHERE status IN ('done', 'enroute')
         AND lat IS NOT NULL AND lng IS NOT NULL`
    );
    const snapshot = await loadDispatchSnapshot(db);
    const fleet = snapshot.map((station) => ({
      ...station,
      workers: (station.workers || []).filter((worker) => worker.status === 'available' || worker.status === 'busy')
        .map((worker) => ({ ...worker, activeOrders: 0, slotLoads: null })),
    }));
    const prepared = orders.map((order) => ({
      id: order.id,
      type: order.type_key,
      lat: Number(order.lat),
      lng: Number(order.lng),
      date: order.date_str || '',
      time: order.time_slot || '',
      noteTags: extractNoteTags(order.note),
      workerId: order.worker_id || '',
      auto: Number(order.ai_dispatch) === 1 ? 1 : 0,
    }));
    const result = replay(prepared, fleet);
    res.json({
      code: 200,
      data: {
        orders: result.orders,
        baseline: result.baseline,
        weighted: result.weighted,
        overrides: compareOverrides(prepared, fleet),
        outcomes: await summarizeOutcomes(db),
        note: '坐标回放只统计带客户坐标的订单。outcomes 记下完成是否按时、客户评分和取消。different 是人工派单时没有选当时第一名的订单。',
      },
    });
  } catch (err) {
    console.error('回放失败:', err);
    fail(res, 500, '回放失败');
  }
});

router.get('/recommendations', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const [orders] = await db.query(
      "SELECT * FROM orders WHERE status = 'pending' ORDER BY created_at DESC, id DESC"
    );
    const snapshot = await loadDispatchSnapshot(db);
    const data = [];
    for (const order of orders) {
      if (session.role === 'station' && order.station_id && order.station_id !== session.subjectId) continue;
      data.push(await decorate(order, snapshot));
    }
    res.json({ code: 200, data });
  } catch (err) {
    console.error('批量推荐失败:', err);
    fail(res, 500, '推荐失败');
  }
});

router.get('/', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  try {
    let sql = `${ORDER_LIST} ORDER BY o.created_at DESC, o.id DESC`;
    let params = [];
    if (session.role === 'station') {
      sql = `${ORDER_LIST} WHERE o.station_id = ? ORDER BY o.created_at DESC, o.id DESC`;
      params = [session.subjectId];
    } else if (session.role === 'worker') {
      sql = `${ORDER_LIST} WHERE o.worker_id = ? ORDER BY o.created_at DESC, o.id DESC`;
      params = [session.subjectId];
    }
    const [data] = await db.query(sql, params);
    res.json({ code: 200, data: data.map(publicOrder) });
  } catch (err) {
    console.error('查询订单失败:', err);
    fail(res, 500, '查询失败');
  }
});

router.post('/', async (req, res) => {
  const { type, addr, phone, note, date, time, lat, lng, stationId } = req.body || {};
  if (!type || !String(addr || '').trim()) return fail(res, 400, '服务类型和地址为必填项');
  if (!String(phone || '').trim()) return fail(res, 400, '请填写手机号');

  const id = 'CS' + Date.now() + crypto.randomBytes(3).toString('hex');
  const viewToken = crypto.randomBytes(16).toString('hex');
  const createdTime = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const point = readPoint(lat, lng);

  const insertData = {
    id,
    type_key: type,
    type_name: typeNames[type] || type,
    addr: String(addr).trim(),
    station_id: stationId || '',
    worker_id: '',
    status: 'pending',
    date_str: date || '今日',
    time_slot: time || '',
    price: priceMap[type] || 0,
    note: note || '',
    phone: String(phone).trim(),
    created_time: createdTime,
    created_at: new Date(),
    view_token: viewToken,
    lat: point.lat,
    lng: point.lng,
    ai_dispatch: 0,
    ai_reason: point.lat == null ? '没有服务坐标，留给站长' : '',
  };

  try {
    await db.query('INSERT INTO orders SET ?', insertData);
  } catch (err) {
    console.error('创建订单失败:', err);
    return fail(res, 500, '创建订单失败');
  }

  res.status(201).json({
    code: 200,
    data: {
      ...publicOrder(insertData),
      viewToken,
    },
  });

  runAutoDispatch(id).catch((err) => console.error('自动派单失败:', err));
});

router.get('/:id/recommend', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (orders.length === 0) return fail(res, 404, '订单不存在');
    if (session.role === 'station' && orders[0].station_id && orders[0].station_id !== session.subjectId) {
      return deny(res);
    }
    const snapshot = await loadDispatchSnapshot(db);
    res.json({ code: 200, data: await decorate(orders[0], snapshot) });
  } catch (err) {
    console.error('推荐失败:', err);
    fail(res, 500, '推荐失败');
  }
});

router.put('/:id/dispatch', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  const workerId = req.body && req.body.workerId;
  if (!workerId) return fail(res, 400, '请指定工人');
  if (session.role === 'worker' && workerId !== session.subjectId) return deny(res);
  try {
    const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (orders.length === 0) return fail(res, 404, '订单不存在');
    if (session.role === 'station' && orders[0].station_id && orders[0].station_id !== session.subjectId) {
      return deny(res);
    }
    const snapshot = await loadDispatchSnapshot(db);
    const chosenWorker = findWorker(snapshot, workerId);
    if (!chosenWorker) return fail(res, 404, '工人不存在');
    if (session.role === 'station' && chosenWorker.station.id !== session.subjectId) return deny(res);

    const decision = await buildDecision(orders[0], snapshot);
    const chosen = (decision.candidates || []).find((item) => item.workerId === workerId);
    const reason = chosen ? chosen.reason : decision.reason;
    if (session.role === 'worker') {
      const allowed = (decision.candidates || []).some((item) => item.workerId === workerId);
      if (!allowed) return fail(res, 400, '当前不能接这张订单');
    }
    const tags = await tagsFor(orders[0]);
    const result = await claimOrder(db, snapshot, {
      order: orders[0],
      workerId,
      reason,
      auto: false,
      noteTags: tags,
    });
    await saveDecision(db, orders[0].id, 'manual', {
      outcome: 'assigned',
      workerId,
      reason,
      required: decision.required,
      score: chosen ? chosen.score : null,
      candidates: decision.candidates,
      rejected: decision.rejected,
    }, tags);
    res.json({ code: 200, msg: `派单成功，已分配给 ${result.workerName}`, data: result });
  } catch (err) {
    sendClaimError(res, err);
  }
});

router.put('/:id/review', async (req, res) => {
  const rating = Number(req.body && req.body.rating);
  const review = String((req.body && req.body.review) || '').trim().slice(0, 200);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return fail(res, 400, '请选择 1 到 5 星');
  try {
    const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (orders.length === 0) return fail(res, 404, '订单不存在');
    const order = orders[0];
    const viewToken = req.body && req.body.viewToken;
    if (!viewToken || String(viewToken) !== String(order.view_token || '')) return fail(res, 401, '不能评价这张订单');
    if (order.status !== 'done') return fail(res, 400, '完成后才能评价');
    if (order.rating) return fail(res, 409, '已经评价过');
    const [updated] = await db.query(
      'UPDATE orders SET rating = ?, review = ? WHERE id = ? AND (rating IS NULL OR rating = 0)',
      [rating, review, order.id]
    );
    if (updated.affectedRows !== 1) return fail(res, 409, '已经评价过');
    const workerRating = await refreshWorkerRating(db, order.worker_id);
    await recordResult(db, order.id, { result_rating: rating });
    res.json({ code: 200, msg: '感谢评价', data: { rating, workerRating } });
  } catch (err) {
    console.error('评价失败:', err);
    fail(res, 500, '评价失败');
  }
});

router.put('/:id/complete', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  try {
    const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (orders.length === 0) return fail(res, 404, '订单不存在');
    if (session.role === 'worker' && orders[0].worker_id !== session.subjectId) return deny(res);
    if (session.role === 'station' && orders[0].station_id !== session.subjectId) return deny(res);
    const end = scheduleEndsAt({
      date: orders[0].date_str,
      time: orders[0].time_slot,
      type: orders[0].type_key,
      noteTags: extractNoteTags(orders[0].note),
    });
    await completeOrder(db, req.params.id);
    const onTime = end ? (end.getTime() >= Date.now() ? 1 : 0) : null;
    await recordResult(db, req.params.id, { result_status: 'done', result_on_time: onTime });
    res.json({ code: 200, msg: '订单已完结' });
  } catch (err) {
    sendClaimError(res, err);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (orders.length === 0) return fail(res, 404, '订单不存在');
    const order = orders[0];
    const viewToken = req.body && req.body.viewToken;
    const tokenOk = viewToken && order.view_token && String(viewToken) === String(order.view_token);
    if (!tokenOk) {
      const session = await readSession(db, req);
      const stationOk = session && session.role === 'station' && order.station_id === session.subjectId;
      const enterpriseOk = session && session.role === 'enterprise';
      if (!stationOk && !enterpriseOk) return fail(res, 401, '请先登录');
    }
    await cancelOrder(db, req.params.id, req.body && req.body.reason);
    await recordResult(db, req.params.id, { result_status: 'cancelled' });
    res.json({ code: 200, msg: '订单取消成功' });
  } catch (err) {
    sendClaimError(res, err);
  }
});

function readPoint(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return { lat: null, lng: null };
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return { lat: null, lng: null };
  return { lat: la, lng: ln };
}

function findWorker(snapshot, workerId) {
  for (const station of snapshot) {
    const worker = (station.workers || []).find((item) => item.id === workerId);
    if (worker) return { station, worker };
  }
  return null;
}

async function tagsFor(order) {
  const stored = await noteTagsForOrder(db, order);
  return stored == null ? extractNoteTags(order.note) : stored;
}

async function buildDecision(order, snapshot) {
  const noteTags = await tagsFor(order);
  return decideDispatch(
    {
      type: order.type_key,
      lat: order.lat,
      lng: order.lng,
      date: order.date_str,
      time: order.time_slot,
      noteTags,
    },
    snapshot,
    { mode: order.lat == null || order.lng == null ? 'advise' : 'auto' }
  );
}

async function decorate(order, snapshot) {
  const decision = await buildDecision(order, snapshot);
  return {
    orderId: order.id,
    outcome: decision.outcome,
    workerId: decision.workerId || null,
    stationId: decision.stationId || null,
    reason: decision.reason,
    score: decision.score || null,
    required: decision.required || [],
    candidates: decision.candidates || [],
  };
}

async function runAutoDispatch(orderId, options = {}) {
  const [orders] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (orders.length === 0 || orders[0].status !== 'pending') return;
  const order = orders[0];
  if (order.lat == null || order.lng == null) return;

  if (options.skipManual) {
    const [manual] = await db.query(
      "SELECT id FROM dispatch_decisions WHERE order_id = ? AND source = 'manual' LIMIT 1",
      [orderId]
    );
    if (manual.length > 0) return;
  }

  let noteTags;
  if (options.reuseTags) {
    const stored = await noteTagsForOrder(db, order);
    noteTags = stored == null ? extractNoteTags(order.note) : stored;
  } else {
    const keywordTags = extractNoteTags(order.note);
    const modelTags = await extractModelTags(order.note);
    noteTags = [...new Set([...keywordTags, ...modelTags])];
  }
  const snapshot = await loadDispatchSnapshot(db);
  const decision = decideDispatch(
    {
      type: order.type_key,
      lat: Number(order.lat),
      lng: Number(order.lng),
      date: order.date_str,
      time: order.time_slot,
      noteTags,
    },
    snapshot,
    { mode: 'auto' }
  );
  const source = options.source || 'auto';
  let unchanged = false;
  if (options.skipUnchanged) {
    const [latest] = await db.query(
      'SELECT outcome, worker_id, reason FROM dispatch_decisions WHERE order_id = ? ORDER BY id DESC LIMIT 1',
      [orderId]
    );
    unchanged = latest.length > 0
      && latest[0].outcome === decision.outcome
      && (latest[0].worker_id || null) === (decision.workerId || null)
      && (latest[0].reason || '') === (decision.reason || '');
  }
  if (!unchanged) {
    await saveDecision(db, orderId, source, decision, noteTags);
    if (decision.outcome !== 'assigned') {
      await db.query(
        "UPDATE orders SET ai_reason = ?, ai_dispatch = 0 WHERE id = ? AND status = 'pending'",
        [decision.reason, orderId]
      );
    }
  }
  if (decision.outcome !== 'assigned') return;

  try {
    await claimOrder(db, snapshot, {
      order,
      workerId: decision.workerId,
      reason: decision.reason,
      auto: true,
      noteTags,
    });
  } catch (err) {
    const message = err instanceof ClaimError ? err.message : '自动认领失败，留给站长';
    await db.query(
      "UPDATE orders SET ai_reason = ? WHERE id = ? AND status = 'pending'",
      [message, orderId]
    );
  }
}

async function retryPending() {
  const released = await releaseOverdue(db);
  for (const orderId of released) {
    await recordResult(db, orderId, { result_status: 'released' });
  }
  const [rows] = await db.query(
    `SELECT id FROM orders
     WHERE status = 'pending'
       AND lat IS NOT NULL AND lng IS NOT NULL
       AND created_at IS NOT NULL
       AND created_at <= DATE_SUB(NOW(), INTERVAL 2 MINUTE)`
  );
  for (const row of rows) {
    try {
      await runAutoDispatch(row.id, {
        reuseTags: true,
        skipManual: true,
        skipUnchanged: true,
        source: 'retry',
      });
    } catch (err) {
      console.error('重试派单失败:', row.id, err.message);
    }
  }
}

module.exports = router;
module.exports.retryPending = retryPending;
