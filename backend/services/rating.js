function averageRating(values) {
  const nums = (values || [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0 && value <= 5);
  if (nums.length === 0) return null;
  return Math.round((nums.reduce((sum, value) => sum + value, 0) / nums.length) * 100) / 100;
}

function blendedRating(prior, reviews) {
  const nums = (reviews || [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0 && value <= 5);
  const base = Number(prior);
  const hasPrior = Number.isFinite(base) && base > 0 && base <= 5;
  if (!hasPrior) return averageRating(nums);
  const sum = Math.min(5, base) + nums.reduce((total, value) => total + value, 0);
  return Math.round((sum / (1 + nums.length)) * 100) / 100;
}

async function refreshWorkerRating(db, workerId) {
  if (!workerId) return null;
  const [workers] = await db.query('SELECT rating, rating_prior FROM workers WHERE id = ?', [workerId]);
  if (workers.length === 0) return null;
  let prior = workers[0].rating_prior;
  if (prior == null) {
    prior = workers[0].rating;
    await db.query(
      'UPDATE workers SET rating_prior = ? WHERE id = ? AND rating_prior IS NULL',
      [prior, workerId]
    );
  }
  const [rows] = await db.query(
    `SELECT rating FROM orders
     WHERE worker_id = ? AND status = 'done' AND rating IS NOT NULL AND rating > 0`,
    [workerId]
  );
  const next = blendedRating(prior, rows.map((row) => row.rating));
  if (next == null) return null;
  await db.query('UPDATE workers SET rating = ? WHERE id = ?', [next, workerId]);
  return next;
}

module.exports = { averageRating, blendedRating, refreshWorkerRating };
