require('./env');
const fs = require('fs');
const path = require('path');
const db = require('./db');
(async () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  await db.query(sql);
  console.log('Database schema is ready.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
