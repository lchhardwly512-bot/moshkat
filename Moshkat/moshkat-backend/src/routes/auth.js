const router = require('express').Router();
const db = require('../db');
const { sign, wrap } = require('../auth');
const { sendOtp } = require('../services/sms');

const normalize = (p) => String(p || '').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/\D/g, '');
const validPhone = (p) => /^09\d{9}$/.test(p);

router.post('/request-otp', wrap(async (req, res) => {
  const phone = normalize(req.body.phone);
  if (!validPhone(phone)) return res.status(400).json({ error: 'شماره موبایل نامعتبر است' });
  const recent = await db.query(
    "SELECT count(*)::int AS c FROM otp_codes WHERE phone=$1 AND expires_at > now() - interval '8 minutes'", [phone]);
  if (recent.rows[0].c >= 3) return res.status(429).json({ error: 'تعداد درخواست زیاد است، چند دقیقه صبر کنید' });
  const code = String(Math.floor(10000 + Math.random() * 90000));
  await db.query("INSERT INTO otp_codes(phone,code,expires_at) VALUES ($1,$2, now() + interval '2 minutes')", [phone, code]);
  await sendOtp(phone, code);
  res.json({ ok: true });
}));

// body: { phone, code, name?, as?: 'customer' | 'seller' }
router.post('/verify-otp', wrap(async (req, res) => {
  const phone = normalize(req.body.phone);
  const { code, name } = req.body;
  const as = req.body.as === 'seller' ? 'seller' : 'customer';
  const { rows } = await db.query(
    'SELECT id FROM otp_codes WHERE phone=$1 AND code=$2 AND used=false AND expires_at > now() ORDER BY id DESC LIMIT 1',
    [phone, String(code)]);
  if (!rows[0]) return res.status(400).json({ error: 'کد نامعتبر یا منقضی شده است' });
  await db.query('UPDATE otp_codes SET used=true WHERE id=$1', [rows[0].id]);

  let u = (await db.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
  if (!u) {
    const role = phone === process.env.ADMIN_PHONE ? 'admin' : as;
    u = (await db.query('INSERT INTO users(phone,name,role) VALUES ($1,$2,$3) RETURNING *', [phone, name || null, role])).rows[0];
  } else if (name && !u.name) {
    await db.query('UPDATE users SET name=$1 WHERE id=$2', [name, u.id]);
    u.name = name;
  }
  if (u.is_blocked) return res.status(403).json({ error: 'حساب شما مسدود شده است' });
  // Prevent a customer account from being used in the seller app and vice versa
  if (u.role !== 'admin' && u.role !== as) {
    return res.status(403).json({ error: u.role === 'seller' ? 'این شماره به عنوان فروشنده ثبت شده است' : 'این شماره به عنوان مشتری ثبت شده است' });
  }
  res.json({ token: sign(u), user: { id: u.id, phone: u.phone, name: u.name, role: u.role } });
}));


// SELLERS env: "09121111111:pass1:نام قنادی اول,09122222222:pass2:نام قنادی دوم"
function sellers() {
  return (process.env.SELLERS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [phone, password, ...n] = x.split(':');
    return { phone: normalize(phone), password, name: n.join(':') || 'قنادی' };
  });
}
const crypto = require('crypto');
const same = (a, b) => { const A = Buffer.from(String(a)), B = Buffer.from(String(b)); return A.length === B.length && crypto.timingSafeEqual(A, B); };

// Customers: no password. Just phone + name.
router.post('/customer-login', wrap(async (req, res) => {
  const phone = normalize(req.body.phone);
  const name = String(req.body.name || '').trim();
  if (!validPhone(phone)) return res.status(400).json({ error: 'شماره موبایل نامعتبر است' });
  if (!name) return res.status(400).json({ error: 'نام را وارد کنید' });
  if (sellers().some((x) => x.phone === phone) || phone === normalize(process.env.ADMIN_PHONE))
    return res.status(403).json({ error: 'این شماره برای مشتری مجاز نیست' });
  let u = (await db.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
  if (!u) u = (await db.query("INSERT INTO users(phone,name,role) VALUES ($1,$2,'customer') RETURNING *", [phone, name])).rows[0];
  if (u.is_blocked) return res.status(403).json({ error: 'حساب شما مسدود شده است' });
  res.json({ token: sign(u), user: { id: u.id, phone: u.phone, name: u.name, role: u.role } });
}));

// Only the sellers listed in SELLERS can log in. Their shop is created+approved automatically.
router.post('/seller-login', wrap(async (req, res) => {
  const phone = normalize(req.body.phone);
  const sel = sellers().find((x) => x.phone === phone);
  if (!sel || !same(sel.password, req.body.password || '')) return res.status(401).json({ error: 'شماره یا رمز اشتباه است' });
  let u = (await db.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
  if (!u) u = (await db.query("INSERT INTO users(phone,name,role) VALUES ($1,$2,'seller') RETURNING *", [phone, sel.name])).rows[0];
  else if (u.role !== 'seller') u = (await db.query("UPDATE users SET role='seller' WHERE id=$1 RETURNING *", [u.id])).rows[0];
  if (u.is_blocked) return res.status(403).json({ error: 'حساب شما مسدود شده است' });
  await db.query(
    `INSERT INTO shops(owner_id,name,address,contact_phone,status,commission_percent)
     VALUES ($1,$2,'آدرس را در تنظیمات فروشگاه وارد کنید',$3,'approved',$4) ON CONFLICT (owner_id) DO NOTHING`,
    [u.id, sel.name, phone, process.env.DEFAULT_COMMISSION_PERCENT || 10]);
  res.json({ token: sign(u), user: { id: u.id, phone: u.phone, name: u.name, role: u.role } });
}));

router.post('/admin-login', wrap(async (req, res) => {
  const phone = normalize(req.body.phone);
  if (!process.env.ADMIN_PASSWORD || phone !== normalize(process.env.ADMIN_PHONE) || !same(process.env.ADMIN_PASSWORD, req.body.password || ''))
    return res.status(401).json({ error: 'شماره یا رمز اشتباه است' });
  let u = (await db.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
  if (!u) u = (await db.query("INSERT INTO users(phone,name,role) VALUES ($1,'مدیر','admin') RETURNING *", [phone])).rows[0];
  else if (u.role !== 'admin') u = (await db.query("UPDATE users SET role='admin' WHERE id=$1 RETURNING *", [u.id])).rows[0];
  res.json({ token: sign(u), user: { id: u.id, phone: u.phone, name: u.name, role: u.role } });
}));

module.exports = router;
