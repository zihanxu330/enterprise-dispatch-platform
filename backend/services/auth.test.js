const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { ensureDispatchSchema } = require('../schema');
const { recordFailure, tooManyAttempts, clearFailures } = require('./auth');

test.before(async () => {
  await ensureDispatchSchema(db);
});

test('登录失败记在数据库里，十五分钟内八次锁定', async () => {
  const key = `test|lock|${Date.now()}`;
  try {
    await db.query(
      'INSERT INTO login_failures (attempt_key, failed_at) VALUES (?, DATE_SUB(NOW(), INTERVAL 20 MINUTE))',
      [key]
    );
    assert.equal(await tooManyAttempts(db, key), false);
    for (let i = 0; i < 8; i += 1) await recordFailure(db, key);
    assert.equal(await tooManyAttempts(db, key), true);
    await clearFailures(db, key);
    assert.equal(await tooManyAttempts(db, key), false);
  } finally {
    await clearFailures(db, key);
  }
});

test.after(async () => {
  await db.pool.end();
});
