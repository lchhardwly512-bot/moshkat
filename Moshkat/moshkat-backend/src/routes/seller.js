const router = require('express').Router();
const db = require('../db');
const { authenticate, requireRole, requireApprovedShop, wrap } = require('../auth');
const { notify } = require('../notify');

router.use(authenticate, requireRole('seller'));

// Register / update shop profile (before approval, shop is 'pending')
router.post('/shop', wrap(async (req, res) => {
  const { name, description, address, city, contact_phone, logo_url, documents_url } = req.body;
  if (!name || !address || !contact_phone) return res.status(400).json({ error: 'نام، آدرس و شماره تماس الزامی است' });
  const r = await db.query(
    `INSERT INTO shops(owner_id,name,description,address,city,contact_phone,logo_url,documents_url,commission_percent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (owner_id) DO UPDATE SET name=$2,description=$3,address=$4,city=$5,contact_phone=$6,
       logo_url=COALESCE($7,shops.logo_url), documents_url=COALESCE($8,shops.documents_url)
     RETURNING *`,
    [req.user.id, name, description || null, address, city || null, contact_phone, logo_url || null,
     documents_url || null, process.env.DEFAULT_COMMISSION_PERCENT || 10]);
  res.json(r.rows[0]);
}));

router.get('/shop', wrap(async (req, res) => {
  const s = (await db.query('SELECT * FROM shops WHERE owner_id=$1', [req.user.id])).rows[0];
  res.json(s || null);
}));

// Everything below requires an approved shop and is scoped to req.shop.id
router.use(wrap(requireApprovedShop));

router.get('/products', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM products WHERE shop_id=$1 ORDER BY id DESC', [req.shop.id])).rows);
}));

router.post('/products', wrap(async (req, res) => {
  const { name, description, price_toman, weight_grams, stock, image_url, variants, category_id } = req.body;
  if (!name || !(Number(price_toman) >= 0)) return res.status(400).json({ error: 'نام و قیمت الزامی است' });
  const r = await db.query(
    `INSERT INTO products(shop_id,category_id,name,description,price_toman,weight_grams,stock,image_url,variants)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [req.shop.id, category_id || null, name, description || null, price_toman, weight_grams || null,
     stock || 0, image_url || null, JSON.stringify(variants || [])]);
  res.json(r.rows[0]);
}));

router.put('/products/:id', wrap(async (req, res) => {
  const { name, description, price_toman, weight_grams, stock, image_url, variants, category_id, is_active } = req.body;
  const r = await db.query(
    `UPDATE products SET name=COALESCE($3,name), description=COALESCE($4,description),
       price_toman=COALESCE($5,price_toman), weight_grams=COALESCE($6,weight_grams), stock=COALESCE($7,stock),
       image_url=COALESCE($8,image_url), variants=COALESCE($9,variants), category_id=COALESCE($10,category_id),
       is_active=COALESCE($11,is_active)
     WHERE id=$1 AND shop_id=$2 RETURNING *`,
    [req.params.id, req.shop.id, name, description, price_toman, weight_grams, stock, image_url,
     variants ? JSON.stringify(variants) : null, category_id, is_active]);
  if (!r.rows[0]) return res.status(404).json({ error: 'محصول یافت نشد' });
  res.json(r.rows[0]);
}));

router.delete('/products/:id', wrap(async (req, res) => {
  await db.query('UPDATE products SET is_active=false WHERE id=$1 AND shop_id=$2', [req.params.id, req.shop.id]);
  res.json({ ok: true });
}));

router.get('/orders', wrap(async (req, res) => {
  const { status } = req.query;
  const { rows } = await db.query(
    `SELECT o.*, u.name AS customer_name, u.phone AS customer_phone,
       (SELECT json_agg(oi) FROM order_items oi WHERE oi.order_id=o.id) AS items
     FROM orders o JOIN users u ON u.id=o.customer_id
     WHERE o.shop_id=$1 AND ($2::text IS NULL OR o.status=$2) ORDER BY o.id DESC`, [req.shop.id, status || null]);
  res.json(rows);
}));

const NEXT = {
  new: ['confirmed', 'rejected'],
  confirmed: ['preparing'],
  preparing: ['ready'],
  ready: ['completed'],
};
const LABEL = { confirmed: 'تأیید شد', rejected: 'رد شد', preparing: 'در حال آماده‌سازی است', ready: 'آماده تحویل است', completed: 'تکمیل شد' };

router.post('/orders/:id/status', wrap(async (req, res) => {
  const { status } = req.body;
  const o = (await db.query('SELECT * FROM orders WHERE id=$1 AND shop_id=$2', [req.params.id, req.shop.id])).rows[0];
  if (!o) return res.status(404).json({ error: 'سفارش یافت نشد' });
  if (!(NEXT[o.status] || []).includes(status)) return res.status(400).json({ error: 'تغییر وضعیت مجاز نیست' });
  await db.query('UPDATE orders SET status=$1 WHERE id=$2', [status, o.id]);
  if (status === 'rejected') {
    // return stock
    await db.query(`UPDATE products p SET stock = p.stock + oi.quantity FROM order_items oi
                    WHERE oi.order_id=$1 AND oi.product_id=p.id`, [o.id]);
  }
  await notify(o.customer_id, 'وضعیت سفارش', `سفارش شماره ${o.id} ${LABEL[status]}`);
  res.json({ ok: true });
}));

// Custom-cake orders arrive with price 0: the seller quotes a price (only while the order is new)
router.post('/orders/:id/quote', wrap(async (req, res) => {
  const price = Math.round(Number(req.body.price_toman));
  if (!(price > 0)) return res.status(400).json({ error: 'قیمت نامعتبر است' });
  const o = (await db.query("SELECT * FROM orders WHERE id=$1 AND shop_id=$2 AND status='new' AND custom_request IS NOT NULL", [req.params.id, req.shop.id])).rows[0];
  if (!o) return res.status(400).json({ error: 'امکان قیمت‌گذاری این سفارش نیست' });
  const sub = Number(o.subtotal_toman) + price;
  const com = Math.round((sub * Number(o.commission_percent)) / 100);
  await db.query('UPDATE orders SET subtotal_toman=$1, commission_toman=$2, seller_amount_toman=$3 WHERE id=$4', [sub, com, sub - com, o.id]);
  await notify(o.customer_id, 'قیمت کیک سفارشی', `قیمت سفارش ${o.id}: ${sub} تومان`);
  res.json({ ok: true });
}));

router.get('/reports', wrap(async (req, res) => {
  const t = (await db.query(
    `SELECT count(*)::int AS orders, COALESCE(sum(subtotal_toman),0) AS gross,
            COALESCE(sum(commission_toman),0) AS commission, COALESCE(sum(seller_amount_toman),0) AS net
     FROM orders WHERE shop_id=$1 AND status='completed'`, [req.shop.id])).rows[0];
  const daily = (await db.query(
    `SELECT date_trunc('day',created_at)::date AS day, sum(subtotal_toman) AS gross, sum(seller_amount_toman) AS net
     FROM orders WHERE shop_id=$1 AND status='completed' AND created_at > now()-interval '30 days'
     GROUP BY 1 ORDER BY 1`, [req.shop.id])).rows;
  const settled = (await db.query(
    "SELECT COALESCE(sum(amount_toman),0) AS paid FROM settlements WHERE shop_id=$1 AND status='paid'", [req.shop.id])).rows[0];
  const settlements = (await db.query('SELECT * FROM settlements WHERE shop_id=$1 ORDER BY id DESC', [req.shop.id])).rows;
  res.json({ totals: t, commission_percent: req.shop.commission_percent, daily,
             settled_toman: settled.paid, unsettled_toman: Number(t.net) - Number(settled.paid), settlements });
}));

module.exports = router;
