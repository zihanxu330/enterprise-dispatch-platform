const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

async function columnExists(db, table, column) {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS c
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(rows[0].c) > 0;
}

async function ensureDispatchSchema(db) {
  if (!(await columnExists(db, 'orders', 'view_token'))) {
    await db.query('ALTER TABLE orders ADD COLUMN view_token VARCHAR(64) NULL');
  }
  if (!(await columnExists(db, 'orders', 'created_at'))) {
    await db.query('ALTER TABLE orders ADD COLUMN created_at DATETIME NULL');
  }
  if (!(await columnExists(db, 'orders', 'lat'))) {
    await db.query('ALTER TABLE orders ADD COLUMN lat DECIMAL(10,6) NULL');
  }
  if (!(await columnExists(db, 'orders', 'lng'))) {
    await db.query('ALTER TABLE orders ADD COLUMN lng DECIMAL(10,6) NULL');
  }

  await db.query(`CREATE TABLE IF NOT EXISTS dispatch_decisions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    order_id VARCHAR(64) NOT NULL,
    source VARCHAR(16) NOT NULL,
    note_tags VARCHAR(255) NOT NULL,
    outcome VARCHAR(16) NOT NULL,
    worker_id VARCHAR(64) NULL,
    reason VARCHAR(200) NULL,
    detail MEDIUMTEXT NULL,
    created_at DATETIME NOT NULL,
    result_status VARCHAR(16) NULL,
    result_on_time TINYINT NULL,
    result_rating DECIMAL(3,2) NULL,
    INDEX idx_decision_order (order_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  if (!(await columnExists(db, 'dispatch_decisions', 'result_status'))) {
    await db.query('ALTER TABLE dispatch_decisions ADD COLUMN result_status VARCHAR(16) NULL');
  }
  if (!(await columnExists(db, 'dispatch_decisions', 'result_on_time'))) {
    await db.query('ALTER TABLE dispatch_decisions ADD COLUMN result_on_time TINYINT NULL');
  }
  if (!(await columnExists(db, 'dispatch_decisions', 'result_rating'))) {
    await db.query('ALTER TABLE dispatch_decisions ADD COLUMN result_rating DECIMAL(3,2) NULL');
  }
  if (!(await columnExists(db, 'workers', 'rating_prior'))) {
    await db.query('ALTER TABLE workers ADD COLUMN rating_prior DECIMAL(4,2) NULL');
  }
  await db.query('UPDATE workers SET rating_prior = rating WHERE rating_prior IS NULL AND rating IS NOT NULL');

  await db.query(`CREATE TABLE IF NOT EXISTS login_failures (
    id INT AUTO_INCREMENT PRIMARY KEY,
    attempt_key VARCHAR(180) NOT NULL,
    failed_at DATETIME NOT NULL,
    INDEX idx_login_attempt (attempt_key, failed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.query(`CREATE TABLE IF NOT EXISTS sessions (
    token CHAR(64) PRIMARY KEY,
    role VARCHAR(16) NOT NULL,
    subject_id VARCHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    INDEX idx_session_exp (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.query(`CREATE TABLE IF NOT EXISTS enterprise_users (
    id VARCHAR(32) PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    password VARCHAR(100) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await ensureEnterpriseUser(db);
}

async function ensureEnterpriseUser(db) {
  const [rows] = await db.query('SELECT id FROM enterprise_users LIMIT 1');
  if (rows.length > 0) return;

  const id = process.env.ENTERPRISE_USER || 'admin';
  let password = process.env.ENTERPRISE_PASSWORD;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    rememberEnterprisePassword(id, password);
  }
  const hash = await bcrypt.hash(password, 10);
  await db.query(
    'INSERT INTO enterprise_users (id, name, password) VALUES (?, ?, ?)',
    [id, '管理员', hash]
  );
  console.log(`企业端账号 ${id} 已创建，密码写在 backend/.env 的 ENTERPRISE_PASSWORD`);
}

function rememberEnterprisePassword(id, password) {
  const envPath = path.join(__dirname, '.env');
  let text = '';
  try {
    text = fs.readFileSync(envPath, 'utf8');
  } catch (error) {
    text = '';
  }
  if (/^ENTERPRISE_PASSWORD=/m.test(text)) return;
  const prefix = text.length === 0 || text.endsWith('\n') ? '' : '\n';
  const userLine = /^ENTERPRISE_USER=/m.test(text) ? '' : `ENTERPRISE_USER=${id}\n`;
  fs.appendFileSync(envPath, `${prefix}${userLine}ENTERPRISE_PASSWORD=${password}\n`);
}

module.exports = { ensureDispatchSchema };
