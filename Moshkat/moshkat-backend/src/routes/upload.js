// Image upload: JSON body { data: "data:image/jpeg;base64,...." } -> { url: "/uploads/xxx.jpg" }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { authenticate, wrap } = require('../auth');
const dir = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(dir, { recursive: true });

module.exports = [authenticate, wrap(async (req, res) => {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(req.body.data || ''));
  if (!m) return res.status(400).json({ error: 'فقط تصویر JPG/PNG/WEBP مجاز است' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ error: 'حجم تصویر زیاد است' });
  const name = crypto.randomBytes(12).toString('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.writeFileSync(path.join(dir, name), buf);
  res.json({ url: '/uploads/' + name });
})];
module.exports.dir = dir;
