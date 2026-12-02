async function saveDecision(db, orderId, source, decision, noteTags) {
  const detail = JSON.stringify({
    required: decision.required || [],
    score: decision.score == null ? null : decision.score,
    candidates: (decision.candidates || []).slice(0, 8).map((item) => ({
      workerId: item.workerId,
      workerName: item.workerName,
      stationId: item.stationId,
      score: item.score,
      distanceKm: item.distanceKm,
      activeOrders: item.activeOrders,
      reason: item.reason,
    })),
    rejected: (decision.rejected || []).slice(0, 20),
  });
  await db.query(
    `INSERT INTO dispatch_decisions
      (order_id, source, note_tags, outcome, worker_id, reason, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      orderId,
      source,
      JSON.stringify(noteTags || []),
      decision.outcome,
      decision.workerId || null,
      String(decision.reason || '').slice(0, 200),
      detail,
      new Date(),
    ]
  );
}

async function noteTagsForOrder(db, order) {
  const [rows] = await db.query(
    'SELECT note_tags FROM dispatch_decisions WHERE order_id = ? ORDER BY id DESC LIMIT 1',
    [order.id]
  );
  if (rows.length === 0 || !rows[0].note_tags) return null;
  try {
    const parsed = JSON.parse(rows[0].note_tags);
    return Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
}

async function recordResult(db, orderId, patch) {
  const allowed = ['result_status', 'result_on_time', 'result_rating'];
  const sets = [];
  const values = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (sets.length === 0) return;
  const [rows] = await db.query(
    'SELECT id FROM dispatch_decisions WHERE order_id = ? ORDER BY id DESC LIMIT 1',
    [orderId]
  );
  if (rows.length === 0) return;
  values.push(rows[0].id);
  await db.query(`UPDATE dispatch_decisions SET ${sets.join(', ')} WHERE id = ?`, values);
}

async function summarizeOutcomes(db) {
  const [rows] = await db.query(
    `SELECT order_id, source, worker_id, detail, result_status, result_on_time, result_rating
     FROM dispatch_decisions
     ORDER BY id DESC`
  );
  const latest = new Map();
  for (const row of rows) {
    if (!latest.has(row.order_id)) latest.set(row.order_id, row);
  }
  let done = 0;
  let onTime = 0;
  let late = 0;
  let cancelled = 0;
  let ratingSum = 0;
  let ratingCount = 0;
  const different = [];
  for (const row of latest.values()) {
    if (row.result_status === 'done') done += 1;
    if (Number(row.result_on_time) === 1) onTime += 1;
    if (Number(row.result_on_time) === 0) late += 1;
    if (row.result_status === 'cancelled') cancelled += 1;
    if (row.result_rating != null && Number(row.result_rating) > 0) {
      ratingSum += Number(row.result_rating);
      ratingCount += 1;
    }
    if (row.source === 'manual' && row.detail) {
      let detail = null;
      try { detail = JSON.parse(row.detail); } catch (error) { detail = null; }
      const top = detail && detail.candidates && detail.candidates[0];
      if (top && top.workerId && top.workerId !== row.worker_id) {
        different.push({ orderId: row.order_id, chosen: row.worker_id, top: top.workerId });
      }
    }
  }
  return {
    recorded: latest.size,
    done,
    onTime,
    late,
    cancelled,
    avgRating: ratingCount ? Math.round((ratingSum / ratingCount) * 100) / 100 : null,
    differentCount: different.length,
    different: different.slice(0, 20),
  };
}

module.exports = { saveDecision, noteTagsForOrder, recordResult, summarizeOutcomes };
