const router = require('express').Router();
const db = require('../db');
const { authenticate, requireRole, wrap } = require('../auth');
const { notify } = require('../notify');

router.use(authenticate, requireRole('admin'));

router.get('/stats', wrap(async (req, res) => {
  const q = async (sql) => (await db.query(sql)).rows[0];
  res.json({
    customers: (await q("SELECT count(*)::int c FROM users WHERE role='customer'")).c,
    sellers: (await q("SELECT count(*)::int c FROM shops WHERE status='approved'")).c,
    pending_sellers: (await q("SELECT count(*)::int c FROM shops WHERE status='pending'")).c,
    orders: (await q('SELECT count(*)::int c FROM orders')).c,
    gmv_toman: (await q("SELECT COALESCE(sum(subtotal_toman),0) s FROM orders WHERE status='completed'")).s,
    commission_toman: (await q("SELECT COALESCE(sum(commission_toman),0) s FROM orders WHERE status='completed'")).s,
    open_complaints: (await q("SELECT count(*)::int c FROM complaints WHERE status='open'")).c,
  });
}));

router.get('/shops', wrap(async (req, res) => {
  const { status } = req.query;
  res.json((await db.query(
    `SELECT s.*, u.phone AS owner_phone FROM shops s JOIN users u ON u.id=s.owner_id
     WHERE ($1::text IS NULL OR s.status=$1) ORDER BY s.id DESC`, [status || null])).rows);
}));

router.post('/shops/:id/review', wrap(async (req, res) => {
  const { decision } = req.body; // 'approved' | 'rejected' | 'blocked'
  if (!['approved', 'rejected', 'blocked'].includes(decision)) return res.status(400).json({ error: 'تصمیم نامعتبر' });
  const s = (await db.query('UPDATE shops SET status=$1 WHERE id=$2 RETURNING *', [decision, req.params.id])).rows[0];
  if (!s) return res.status(404).json({ error: 'یافت نشد' });
  await notify(s.owner_id, 'وضعیت فروشگاه', decision === 'approved' ? 'فروشگاه شما تأیید شد' : 'درخواست/فروشگاه شما در وضعیت ' + decision + ' قرار گرفت');
  res.json(s);
}));

router.put('/shops/:id/commission', wrap(async (req, res) => {
  const pct = Number(req.body.commission_percent);
  if (!(pct >= 0 && pct <= 100)) return res.status(400).json({ error: 'درصد نامعتبر' });
  res.json((await db.query('UPDATE shops SET commission_percent=$1 WHERE id=$2 RETURNING *', [pct, req.params.id])).rows[0]);
}));

router.put('/shops/:id/featured', wrap(async (req, res) => {
  res.json((await db.query('UPDATE shops SET is_featured=$1 WHERE id=$2 RETURNING *', [!!req.body.is_featured, req.params.id])).rows[0]);
}));

router.get('/users', wrap(async (req, res) => {
  res.json((await db.query('SELECT id,phone,name,role,is_blocked,created_at FROM users ORDER BY id DESC LIMIT 200')).rows);
}));
router.put('/users/:id/block', wrap(async (req, res) => {
  const blocked = !!req.body.is_blocked;
  await db.query("UPDATE users SET is_blocked=$1 WHERE id=$2 AND role<>'admin'", [blocked, req.params.id]);
  res.json({ ok: true });
}));

router.get('/orders', wrap(async (req, res) => {
  res.json((await db.query(
    `SELECT o.*, s.name AS shop_name, u.phone AS customer_phone FROM orders o
     JOIN shops s ON s.id=o.shop_id JOIN users u ON u.id=o.customer_id ORDER BY o.id DESC LIMIT 200`)).rows);
}));

router.get('/categories', wrap(async (req, res) => res.json((await db.query('SELECT * FROM categories')).rows)));
router.post('/categories', wrap(async (req, res) => {
  res.json((await db.query('INSERT INTO categories(name) VALUES ($1) RETURNING *', [req.body.name])).rows[0]);
}));

router.get('/complaints', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM complaints ORDER BY id DESC LIMIT 200')).rows);
}));
router.put('/complaints/:id/resolve', wrap(async (req, res) => {
  await db.query("UPDATE complaints SET status='resolved' WHERE id=$1", [req.params.id]);
  res.json({ ok: true });
}));

// Settlements: create a payout record for a shop, then mark as paid after bank transfer
router.post('/settlements', wrap(async (req, res) => {
  const { shop_id, amount_toman, note } = req.body;
  res.json((await db.query('INSERT INTO settlements(shop_id,amount_toman,note) VALUES ($1,$2,$3) RETURNING *',
    [shop_id, amount_toman, note || null])).rows[0]);
}));
router.put('/settlements/:id/paid', wrap(async (req, res) => {
  const s = (await db.query("UPDATE settlements SET status='paid', paid_at=now() WHERE id=$1 RETURNING *", [req.params.id])).rows[0];
  if (s) {
    const shop = (await db.query('SELECT owner_id FROM shops WHERE id=$1', [s.shop_id])).rows[0];
    await notify(shop.owner_id, 'تسویه حساب', `مبلغ ${s.amount_toman} تومان تسویه شد`);
  }
  res.json(s);
}));
router.get('/finance', wrap(async (req, res) => {
  const owed = (await db.query(
    `SELECT s.id, s.name,
       COALESCE((SELECT sum(seller_amount_toman) FROM orders o WHERE o.shop_id=s.id AND o.status='completed'),0) AS earned,
       COALESCE((SELECT sum(amount_toman) FROM settlements t WHERE t.shop_id=s.id AND t.status='paid'),0) AS settled
     FROM shops s WHERE s.status='approved'`)).rows;
  res.json(owed.map((r) => ({ ...r, balance_toman: Number(r.earned) - Number(r.settled) })));
}));

module.exports = router;
