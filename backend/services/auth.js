const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const COOKIE = 'jiajia_session';
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
const WINDOW_MINUTES = 15;
const MAX_ATTEMPTS = 8;

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function clientKey(req, role, id) {
  const ip = req.ip || req.socket?.remoteAddress || '';
  return `${role}|${String(id || '').slice(0, 64)}|${ip}`;
}

function attemptKey(key) {
  return String(key || '').slice(0, 180);
}

async function tooManyAttempts(db, key) {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS c FROM login_failures
     WHERE attempt_key = ? AND failed_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [attemptKey(key), WINDOW_MINUTES]
  );
  return Number(rows[0].c) >= MAX_ATTEMPTS;
}

async function recordFailure(db, key) {
  await db.query(
    'INSERT INTO login_failures (attempt_key, failed_at) VALUES (?, NOW())',
    [attemptKey(key)]
  );
  await db.query(
    'DELETE FROM login_failures WHERE failed_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)',
    [WINDOW_MINUTES]
  );
}

async function clearFailures(db, key) {
  await db.query('DELETE FROM login_failures WHERE attempt_key = ?', [attemptKey(key)]);
}

async function verifyPassword(stored, input) {
  const hashed = typeof stored === 'string' && /^\$2[aby]\$/.test(stored);
  const compared = await bcrypt.compare(String(input || ''), hashed ? stored : DUMMY_HASH);
  if (hashed) return { ok: compared, upgrade: false };
  const plain = typeof stored === 'string' && stored.length > 0 && stored === String(input || '');
  return { ok: plain, upgrade: plain };
}

function writeSessionCookie(res, token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`
  );
}

async function createSession(db, res, { role, subjectId }) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await db.query(
    'INSERT INTO sessions (token, role, subject_id, expires_at) VALUES (?, ?, ?, ?)',
    [token, role, subjectId, expires]
  );
  writeSessionCookie(res, token, 12 * 60 * 60);
  return token;
}

async function destroySession(db, req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) await db.query('DELETE FROM sessions WHERE token = ?', [token]);
  writeSessionCookie(res, '', 0);
}

async function readSession(db, req) {
  const token = parseCookies(req)[COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [rows] = await db.query(
    'SELECT role, subject_id, expires_at FROM sessions WHERE token = ?',
    [token]
  );
  if (rows.length === 0) return null;
  if (new Date(rows[0].expires_at).getTime() <= Date.now()) {
    await db.query('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  return { role: rows[0].role, subjectId: rows[0].subject_id };
}

async function demand(db, req, res, roles) {
  const session = await readSession(db, req);
  if (!session || (roles && !roles.includes(session.role))) {
    res.status(401).json({
      code: 401,
      success: false,
      error: '请先登录',
      message: '请先登录',
      msg: '请先登录',
    });
    return null;
  }
  return session;
}

function deny(res, message = '没有权限') {
  res.status(403).json({
    code: 403,
    success: false,
    error: message,
    message,
    msg: message,
  });
}

module.exports = {
  clientKey,
  tooManyAttempts,
  recordFailure,
  clearFailures,
  verifyPassword,
  createSession,
  destroySession,
  readSession,
  demand,
  deny,
};
