const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../db');
const bcrypt = require('bcryptjs');
const { publicStation, publicWorker } = require('../services/redact');
const { releaseWorkerEnroute } = require('../services/claim');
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
  res.status(status).json({ code: status, success: false, error: message, message, msg: message });
}

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function newId(prefix, table) {
  for (let i = 0; i < 5; i += 1) {
    const id = prefix + crypto.randomBytes(3).toString('hex').toUpperCase();
    const [rows] = await db.query(`SELECT id FROM ${table} WHERE id = ?`, [id]);
    if (rows.length === 0) return id;
  }
  throw new Error('生成编号失败');
}

function stationView(station, workers, withPhone) {
  return {
    ...publicStation(station),
    workers: workers
      .filter((worker) => worker.station_id === station.id)
      .map((worker) => publicWorker(worker, { withPhone })),
  };
}

router.get('/nearest', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return fail(res, 400, '缺少 lat/lng 参数');
  try {
    const [stations] = await db.query('SELECT id, name, addr, address, lng, lat, status, manager FROM stations');
    const [workers] = await db.query('SELECT id, name, station_id, status, skill, rating, orders FROM workers');
    const stationsWithDistance = stations.map((station) => {
      const distance = haversine(parseFloat(lat), parseFloat(lng), station.lat, station.lng);
      const availWorkers = workers.filter((worker) => worker.station_id === station.id && worker.status === 'available');
      return {
        ...stationView(station, availWorkers, false),
        distanceKm: parseFloat(distance.toFixed(1)),
        etaMinutes: Math.max(8, Math.round(distance / 0.25)),
        availableWorkers: availWorkers.length,
      };
    }).sort((a, b) => a.distanceKm - b.distanceKm);

    const best = stationsWithDistance[0];
    if (!best) return fail(res, 404, '没有站点');
    res.json({
      station: best,
      distanceKm: best.distanceKm,
      etaMinutes: best.etaMinutes,
      availableWorkers: best.availableWorkers,
      allStations: stationsWithDistance,
    });
  } catch (err) {
    console.error('获取最近站点失败:', err);
    fail(res, 500, '获取最近站点失败');
  }
});

router.post('/login', async (req, res) => {
  try {
    const { id, password } = req.body || {};
    if (!id || !password) return fail(res, 400, '站点编号和密码不能为空');
    const key = clientKey(req, 'station', id);
    if (await tooManyAttempts(db, key)) return fail(res, 429, '尝试次数过多，请稍后再试');

    const [rows] = await db.query('SELECT * FROM stations WHERE id = ?', [id]);
    const checked = await verifyPassword(rows[0] && rows[0].password, password);
    if (rows.length === 0 || !checked.ok) {
      await recordFailure(db, key);
      return fail(res, 401, '账号或密码错误');
    }
    if (checked.upgrade) {
      const newHash = await bcrypt.hash(password, 10);
      await db.query('UPDATE stations SET password = ? WHERE id = ?', [newHash, id]);
    }
    await clearFailures(db, key);
    await createSession(db, res, { role: 'station', subjectId: rows[0].id });
    res.json({ code: 200, success: true, data: publicStation(rows[0]), msg: '登录成功' });
  } catch (err) {
    console.error('站点登录失败:', err);
    fail(res, 500, '服务器错误');
  }
});

router.get('/', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station', 'worker']);
  if (!session) return;
  try {
    const [stations] = await db.query('SELECT id, name, addr, address, lng, lat, status, manager FROM stations');
    const [workers] = await db.query('SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers');
    let list = stations.map((station) => stationView(station, workers, session.role !== 'worker'));
    if (session.role === 'station') {
      list = list.filter((station) => station.id === session.subjectId);
    } else if (session.role === 'worker') {
      const [me] = await db.query('SELECT station_id FROM workers WHERE id = ?', [session.subjectId]);
      const stationId = me[0] && me[0].station_id;
      list = list
        .filter((station) => station.id === stationId)
        .map((station) => ({
          ...station,
          workers: station.workers.map((worker) => publicWorker(worker, { withPhone: worker.id === session.subjectId })),
        }));
    }
    res.json({ code: 200, data: list });
  } catch (err) {
    console.error('查询站点失败:', err);
    fail(res, 500, '查询站点失败');
  }
});

router.post('/', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise']);
  if (!session) return;
  try {
    const { name, address, manager, status, lat, lng, password } = req.body || {};
    if (!name) return fail(res, 400, '站点名称不能为空');
    if (!password || String(password).length < 6) return fail(res, 400, '密码至少 6 位');
    const id = await newId('ST', 'stations');
    const hashed = await bcrypt.hash(String(password), 10);
    await db.query(
      `INSERT INTO stations (id, name, address, manager, status, lat, lng, password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, address || '', manager || '', status || 'active', lat || 0, lng || 0, hashed]
    );
    const [rows] = await db.query(
      'SELECT id, name, addr, address, lng, lat, status, manager FROM stations WHERE id = ?',
      [id]
    );
    res.json({ code: 200, data: publicStation(rows[0]), msg: '站点创建成功' });
  } catch (err) {
    console.error('创建站点失败:', err);
    fail(res, 500, '创建站点失败');
  }
});

router.put('/:id/status', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    if (session.role === 'station' && session.subjectId !== id) return deny(res);
    if (!status || !['active', 'stop'].includes(status)) return fail(res, 400, '状态值无效，必须是 active 或 stop');
    const [check] = await db.query('SELECT id FROM stations WHERE id = ?', [id]);
    if (check.length === 0) return fail(res, 404, '站点不存在');
    await db.query('UPDATE stations SET status = ? WHERE id = ?', [status, id]);
    const [rows] = await db.query(
      'SELECT id, name, addr, address, lng, lat, status, manager FROM stations WHERE id = ?',
      [id]
    );
    res.json({ code: 200, data: publicStation(rows[0]), msg: `站点已${status === 'active' ? '启用' : '停用'}` });
  } catch (err) {
    console.error('更新站点状态失败:', err);
    fail(res, 500, '更新站点状态失败');
  }
});

router.put('/:id', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { id } = req.params;
    if (session.role === 'station' && session.subjectId !== id) return deny(res);
    const { name, address, manager, status, lat, lng } = req.body || {};
    const [check] = await db.query('SELECT id FROM stations WHERE id = ?', [id]);
    if (check.length === 0) return fail(res, 404, '站点不存在');

    const updates = [];
    const values = [];
    if (name) { updates.push('name = ?'); values.push(name); }
    if (address !== undefined) { updates.push('address = ?'); values.push(address); }
    if (manager !== undefined) { updates.push('manager = ?'); values.push(manager); }
    if (status !== undefined) { updates.push('status = ?'); values.push(status); }
    if (lat !== undefined) { updates.push('lat = ?'); values.push(lat); }
    if (lng !== undefined) { updates.push('lng = ?'); values.push(lng); }
    if (updates.length === 0) return fail(res, 400, '没有要更新的字段');
    values.push(id);
    await db.query(`UPDATE stations SET ${updates.join(', ')} WHERE id = ?`, values);
    const [rows] = await db.query(
      'SELECT id, name, addr, address, lng, lat, status, manager FROM stations WHERE id = ?',
      [id]
    );
    res.json({ code: 200, data: publicStation(rows[0]), msg: '站点更新成功' });
  } catch (err) {
    console.error('更新站点失败:', err);
    fail(res, 500, '更新站点失败');
  }
});

router.delete('/:id', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise']);
  if (!session) return;
  try {
    const { id } = req.params;
    const [check] = await db.query('SELECT id FROM stations WHERE id = ?', [id]);
    if (check.length === 0) return fail(res, 404, '站点不存在');
    await db.query('DELETE FROM workers WHERE station_id = ?', [id]);
    await db.query('DELETE FROM stations WHERE id = ?', [id]);
    res.json({ code: 200, msg: '站点删除成功' });
  } catch (err) {
    console.error('删除站点失败:', err);
    fail(res, 500, '删除站点失败');
  }
});

router.get('/:stationId/workers', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { stationId } = req.params;
    if (session.role === 'station' && session.subjectId !== stationId) return deny(res);
    const [workers] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE station_id = ?',
      [stationId]
    );
    res.json({ code: 200, data: workers.map((worker) => publicWorker(worker)) });
  } catch (err) {
    console.error('查询工人失败:', err);
    fail(res, 500, '查询工人失败');
  }
});

router.post('/:stationId/workers', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { stationId } = req.params;
    if (session.role === 'station' && session.subjectId !== stationId) return deny(res);
    const { name, phone, rating, status, password, skill } = req.body || {};
    if (!name) return fail(res, 400, '工人姓名不能为空');
    if (!password || String(password).length < 6) return fail(res, 400, '密码至少 6 位');
    const [check] = await db.query('SELECT id FROM stations WHERE id = ?', [stationId]);
    if (check.length === 0) return fail(res, 404, '站点不存在');
    const workerId = await newId('W', 'workers');
    const hashed = await bcrypt.hash(String(password), 10);
    await db.query(
      `INSERT INTO workers (id, name, phone, rating, rating_prior, status, station_id, skill, password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [workerId, name, phone || '', rating || 4.5, rating || 4.5, status || 'available', stationId, skill || '', hashed]
    );
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [workerId]
    );
    res.json({ code: 200, data: publicWorker(rows[0]), msg: '工人添加成功' });
  } catch (err) {
    console.error('添加工人失败:', err);
    fail(res, 500, '添加工人失败');
  }
});

router.put('/:stationId/workers/:workerId/status', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { stationId, workerId } = req.params;
    if (session.role === 'station' && session.subjectId !== stationId) return deny(res);
    const { status } = req.body || {};
    if (!status || !['available', 'rest'].includes(status)) return fail(res, 400, '状态值无效');
    const [check] = await db.query('SELECT id FROM workers WHERE id = ? AND station_id = ?', [workerId, stationId]);
    if (check.length === 0) return fail(res, 404, '工人不存在');
    await db.query('UPDATE workers SET status = ? WHERE id = ? AND station_id = ?', [status, workerId, stationId]);
    if (status === 'rest') {
      const released = await releaseWorkerEnroute(db, workerId, '工人休息，订单退回重派');
      for (const orderId of released) {
        await recordResult(db, orderId, { result_status: 'released' });
      }
    }
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [workerId]
    );
    res.json({ code: 200, data: publicWorker(rows[0]), msg: '工人状态切换成功' });
  } catch (err) {
    console.error('切换工人状态失败:', err);
    fail(res, 500, '切换工人状态失败');
  }
});

router.put('/:stationId/workers/:workerId', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { stationId, workerId } = req.params;
    if (session.role === 'station' && session.subjectId !== stationId) return deny(res);
    const { name, phone, rating, status, skill } = req.body || {};
    const [check] = await db.query('SELECT id, rating FROM workers WHERE id = ? AND station_id = ?', [workerId, stationId]);
    if (check.length === 0) return fail(res, 404, '工人不存在');
    const updates = [];
    const values = [];
    if (name) { updates.push('name = ?'); values.push(name); }
    if (phone !== undefined) { updates.push('phone = ?'); values.push(phone); }
    if (rating !== undefined) {
      updates.push('rating = ?');
      values.push(rating);
      if (Number(rating) !== Number(check[0].rating)) {
        updates.push('rating_prior = ?');
        values.push(rating);
      }
    }
    if (status !== undefined) { updates.push('status = ?'); values.push(status); }
    if (skill !== undefined) { updates.push('skill = ?'); values.push(skill); }
    if (updates.length === 0) return fail(res, 400, '没有要更新的字段');
    values.push(workerId, stationId);
    await db.query(`UPDATE workers SET ${updates.join(', ')} WHERE id = ? AND station_id = ?`, values);
    if (status === 'rest') {
      const released = await releaseWorkerEnroute(db, workerId, '工人休息，订单退回重派');
      for (const orderId of released) {
        await recordResult(db, orderId, { result_status: 'released' });
      }
    }
    const [rows] = await db.query(
      'SELECT id, name, phone, station_id, status, skill, rating, orders FROM workers WHERE id = ?',
      [workerId]
    );
    res.json({ code: 200, data: publicWorker(rows[0]), msg: '工人信息更新成功' });
  } catch (err) {
    console.error('更新工人失败:', err);
    fail(res, 500, '更新工人失败');
  }
});

router.delete('/:stationId/workers/:workerId', async (req, res) => {
  const session = await demand(db, req, res, ['enterprise', 'station']);
  if (!session) return;
  try {
    const { stationId, workerId } = req.params;
    if (session.role === 'station' && session.subjectId !== stationId) return deny(res);
    const [check] = await db.query('SELECT id FROM workers WHERE id = ? AND station_id = ?', [workerId, stationId]);
    if (check.length === 0) return fail(res, 404, '工人不存在');
    await db.query('DELETE FROM workers WHERE id = ? AND station_id = ?', [workerId, stationId]);
    res.json({ code: 200, msg: '工人删除成功' });
  } catch (err) {
    console.error('删除工人失败:', err);
    fail(res, 500, '删除工人失败');
  }
});

module.exports = router;
