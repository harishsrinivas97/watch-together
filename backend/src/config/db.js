const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');

let pool = null;
let useMemoryFallback = false;

// In-memory store used automatically if MySQL is unreachable during local dev
const memoryStore = {
  users: new Map(),
  usersByEmail: new Map(),
  rooms: new Map(),
  sessions: [],
  messages: new Map()
};

async function initDB() {
  try {
    const sslConfig = process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
    const connection = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      ssl: sslConfig
    });

    const dbName = process.env.DB_NAME || 'watch_together';
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await connection.end();

    pool = mysql.createPool({
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: dbName,
      ssl: sslConfig,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      multipleStatements: true
    });

    // Ensure tables exist
    const schemaPath = path.join(__dirname, '../../../database/schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8')
        .replace(/CREATE DATABASE[\s\S]*?USE\s+\w+;/i, '');
      await pool.query(schemaSql);
    }

    console.log('✅ Connected to MySQL database:', dbName);
    useMemoryFallback = false;
  } catch (err) {
    console.warn('⚠️  MySQL unavailable (' + err.message + '). Running with in-memory store fallback.');
    useMemoryFallback = true;
  }
}

function getPool() {
  return pool;
}

function isMemoryMode() {
  return useMemoryFallback;
}

module.exports = {
  initDB,
  getPool,
  isMemoryMode,
  memoryStore
};
