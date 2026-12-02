require('dotenv').config();
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'housekeeping_db',
  port: Number(process.env.DB_PORT) || 3306,
  charset: 'utf8mb4',
  connectionLimit: 10,
  waitForConnections: true,
  queueLimit: 0
});

// 启动自动检测数据库连接
(async function testDatabaseConnect() {
  try {
    const connection = await pool.getConnection();
    console.log('✅ MySQL 数据库 housekeeping_db 连接正常');
    connection.release();
  } catch (error) {
    console.error('❌ 数据库连接失败，请检查账号/库名/MySQL服务：', error.message);
  }
})();

// 兼容所有路由里 db.query() 调用方式
module.exports = {
  pool,
  query: pool.query.bind(pool)
};