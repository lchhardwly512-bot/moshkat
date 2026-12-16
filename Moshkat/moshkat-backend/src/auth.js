const jwt = require('jsonwebtoken');
const db = require('./db');

function sign(user) {
  return jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '30d' });
}

async function authenticate(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'ورود لازم است' });
  try {
    const p = jwt.verify(token, process.env.JWT_SECRET);
    const { rows } = await db.query('SELECT id, phone, name, role, is_blocked FROM users WHERE id=$1', [p.id]);
    const u = rows[0];
    if (!u) return res.status(401).json({ error: 'کاربر یافت نشد' });
    if (u.is_blocked) return res.status(403).json({ error: 'حساب شما مسدود شده است' });
    req.user = u;
    next();
  } catch {
    res.status(401).json({ error: 'توکن نامعتبر است' });
  }
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'دسترسی ندارید' });

// Seller must own an APPROVED shop. Sets req.shop. Every seller query uses req.shop.id.
async function requireApprovedShop(req, res, next) {
  const { rows } = await db.query('SELECT * FROM shops WHERE owner_id=$1', [req.user.id]);
  const shop = rows[0];
  if (!shop) return res.status(403).json({ error: 'ابتدا فروشگاه خود را ثبت کنید' });
  if (shop.status !== 'approved') return res.status(403).json({ error: 'فروشگاه هنوز تأیید نشده است', shopStatus: shop.status });
  req.shop = shop;
  next();
}

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

module.exports = { sign, authenticate, requireRole, requireApprovedShop, wrap };
