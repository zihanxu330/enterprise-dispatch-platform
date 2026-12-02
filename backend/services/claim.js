const { checkWorker, extractNoteTags, DISPATCH_CONFIG, bookingsOverlap, scheduleEndsAt } = require('./dispatch');

class ClaimError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

async function claimOrder(db, snapshot, { order, workerId, reason, auto, noteTags }) {
  const stationWorker = findWorker(snapshot, workerId);
  if (!stationWorker) throw new ClaimError('工人不存在', 404);

  const gate = checkWorker(
    {
      type: order.type_key,
      lat: order.lat,
      lng: order.lng,
      date: order.date_str,
      time: order.time_slot,
      noteTags: noteTags || extractNoteTags(order.note),
    },
    stationWorker.station,
    { ...stationWorker.worker, activeOrders: 0, slotLoads: null },
    { mode: 'advise' }
  );
  if (!gate.ok) throw new ClaimError(gate.reason, 400);

  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [order.id]);
    if (orders.length === 0) throw new ClaimError('订单不存在', 404);
    if (orders[0].status !== 'pending') throw new ClaimError('订单已不在待派单', 409);

    const [workers] = await conn.query('SELECT * FROM workers WHERE id = ? FOR UPDATE', [workerId]);
    if (workers.length === 0) throw new ClaimError('工人不存在', 404);
    if (workers[0].status !== 'available' && workers[0].status !== 'busy') {
      throw new ClaimError('工人已不是空闲状态', 409);
    }

    const [active] = await conn.query(
      `SELECT date_str, time_slot, type_key, note, lat, lng FROM orders
       WHERE worker_id = ? AND status = 'enroute'
       FOR UPDATE`,
      [workerId]
    );
    const stationPoint = {
      stationLat: stationWorker.station.lat,
      stationLng: stationWorker.station.lng,
    };
    const current = {
      date: orders[0].date_str || '',
      time: orders[0].time_slot || '',
      type: orders[0].type_key,
      lat: orders[0].lat,
      lng: orders[0].lng,
      noteTags: noteTags || extractNoteTags(orders[0].note),
      ...stationPoint,
    };
    const overlapping = active.filter((row) => bookingsOverlap(current, {
      date: row.date_str || '',
      time: row.time_slot || '',
      type: row.type_key,
      lat: row.lat,
      lng: row.lng,
      noteTags: extractNoteTags(row.note),
      ...stationPoint,
    })).length;
    if (overlapping >= DISPATCH_CONFIG.maxActiveOrders) {
      throw new ClaimError('这段时间已排满', 409);
    }

    const [orderUpdate] = await conn.query(
      `UPDATE orders
       SET station_id = ?, worker_id = ?, status = 'enroute', ai_reason = ?, ai_dispatch = ?
       WHERE id = ? AND status = 'pending'`,
      [stationWorker.station.id, workerId, reason || '', auto ? 1 : 0, order.id]
    );
    if (orderUpdate.affectedRows !== 1) throw new ClaimError('订单状态已变化', 409);

    const [workerUpdate] = await conn.query(
      "UPDATE workers SET orders = orders + 1 WHERE id = ? AND status IN ('available', 'busy')",
      [workerId]
    );
    if (workerUpdate.affectedRows !== 1) throw new ClaimError('工人状态已变化', 409);

    await conn.commit();
    return {
      orderId: order.id,
      workerId,
      workerName: workers[0].name,
      stationId: stationWorker.station.id,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function completeOrder(db, orderId) {
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);
    if (orders.length === 0) throw new ClaimError('订单不存在', 404);
    if (orders[0].status !== 'enroute') throw new ClaimError('只有在途订单可以完结', 400);

    const workerId = orders[0].worker_id;
    const [updated] = await conn.query(
      "UPDATE orders SET status = 'done' WHERE id = ? AND status = 'enroute'",
      [orderId]
    );
    if (updated.affectedRows !== 1) throw new ClaimError('订单状态已变化', 409);

    if (workerId) {
      const [left] = await conn.query(
        "SELECT COUNT(*) AS c FROM orders WHERE worker_id = ? AND status = 'enroute'",
        [workerId]
      );
      if (Number(left[0].c) === 0) {
        await conn.query(
          "UPDATE workers SET status = 'available' WHERE id = ? AND status = 'busy'",
          [workerId]
        );
      }
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function cancelOrder(db, orderId, reason) {
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);
    if (orders.length === 0) throw new ClaimError('订单不存在', 404);
    if (orders[0].status !== 'pending') throw new ClaimError('只有待派单可以取消', 400);

    const [updated] = await conn.query(
      "UPDATE orders SET status = 'cancelled', cancel_reason = ? WHERE id = ? AND status = 'pending'",
      [reason || '用户取消', orderId]
    );
    if (updated.affectedRows !== 1) throw new ClaimError('订单状态已变化', 409);

    const workerId = orders[0].worker_id;
    if (workerId) {
      const [left] = await conn.query(
        "SELECT COUNT(*) AS c FROM orders WHERE worker_id = ? AND status = 'enroute'",
        [workerId]
      );
      if (Number(left[0].c) === 0) {
        await conn.query(
          "UPDATE workers SET status = 'available' WHERE id = ? AND status = 'busy'",
          [workerId]
        );
      }
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function releaseEnroute(db, orderId, reason) {
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);
    if (orders.length === 0 || orders[0].status !== 'enroute') {
      await conn.rollback();
      return false;
    }
    const workerId = orders[0].worker_id;
    const [updated] = await conn.query(
      `UPDATE orders
       SET status = 'pending', worker_id = '', ai_dispatch = 0, ai_reason = ?
       WHERE id = ? AND status = 'enroute'`,
      [String(reason || '退回待派单').slice(0, 200), orderId]
    );
    if (updated.affectedRows !== 1) {
      await conn.rollback();
      return false;
    }
    if (workerId) {
      const [left] = await conn.query(
        "SELECT COUNT(*) AS c FROM orders WHERE worker_id = ? AND status = 'enroute'",
        [workerId]
      );
      if (Number(left[0].c) === 0) {
        await conn.query(
          "UPDATE workers SET status = 'available' WHERE id = ? AND status = 'busy'",
          [workerId]
        );
      }
    }
    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function releaseWorkerEnroute(db, workerId, reason) {
  const [rows] = await db.query(
    "SELECT id FROM orders WHERE worker_id = ? AND status = 'enroute'",
    [workerId]
  );
  const released = [];
  for (const row of rows) {
    if (await releaseEnroute(db, row.id, reason)) released.push(row.id);
  }
  return released;
}

async function releaseOverdue(db) {
  const [rows] = await db.query(
    "SELECT id, date_str, time_slot, type_key, note FROM orders WHERE status = 'enroute'"
  );
  const now = Date.now();
  const released = [];
  for (const row of rows) {
    const end = scheduleEndsAt({
      date: row.date_str,
      time: row.time_slot,
      type: row.type_key,
      noteTags: extractNoteTags(row.note),
    });
    if (end && end.getTime() < now && await releaseEnroute(db, row.id, '超过预约结束时间，退回重派')) {
      released.push(row.id);
    }
  }
  return released;
}

function findWorker(snapshot, workerId) {
  for (const station of snapshot) {
    const worker = (station.workers || []).find((item) => item.id === workerId);
    if (worker) return { station, worker };
  }
  return null;
}

module.exports = {
  ClaimError,
  claimOrder,
  completeOrder,
  cancelOrder,
  releaseEnroute,
  releaseWorkerEnroute,
  releaseOverdue,
};
