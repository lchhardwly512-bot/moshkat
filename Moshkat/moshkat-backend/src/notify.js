const db = require('./db');
// Stores in-app notification. Hook FCM push here later.
async function notify(userId, title, body) {
  await db.query('INSERT INTO notifications(user_id,title,body) VALUES ($1,$2,$3)', [userId, title, body]);
}
module.exports = { notify };
