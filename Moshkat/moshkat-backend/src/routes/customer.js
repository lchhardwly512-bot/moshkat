const router = require('express').Router();
const db = require('../db');
const { authenticate, requireRole, wrap } = require('../auth');
const { notify } = require('../notify');
const { requestPayment, verifyPayment } = require('../services/payment');

router.use(authenticate, requireRole('customer'));

// Addresses
router.get('/addresses', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM addresses WHERE user_id=$1', [req.user.id])).rows);
}));
router.post('/addresses', wrap(async (req, res) => {
  const { title, full_address, lat, lng } = req.body;
  if (!full_address) return res.status(400).json({ error: 'آدرس الزامی است' });
  const r = await db.query('INSERT INTO addresses(user_id,title,full_address,lat,lng) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.user.id, title || null, full_address, lat || null, lng || null]);
  res.json(r.rows[0]);
}));
router.delete('/addresses/:id', wrap(async (req, res) => {
  await db.query('DELETE FROM addresses WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));
router.put('/profile', wrap(async (req, res) => {
  await db.query('UPDATE users SET name=$1 WHERE id=$2', [req.body.name, req.user.id]);
  res.json({ ok: true });
}));

/**
 * Create order. Prices are read from the DB, never trusted from the client.
 * Cart may contain items from several shops -> one order per shop.
 * body: { delivery_address, delivery_time, note, items:[{product_id, quantity}],
 *         custom_request?: {shop_id, design, weight, flavor, occasion} }
 */
router.post('/orders', wrap(async (req, res) => {
  const { delivery_address, delivery_time, note, items = [], custom_request } = req.body;
  if (!delivery_address) return res.status(400).json({ error: 'آدرس تحویل الزامی است' });
  const when = new Date(delivery_time);
  if (!delivery_time || isNaN(when)) return res.status(400).json({ error: 'تاریخ و ساعت تحویل را مشخص کنید' });
  if (when.getTime() < Date.now() + 2 * 3600 * 1000) return res.status(400).json({ error: 'زمان تحویل باید حداقل ۲ ساعت دیگر باشد' });
  if (!items.length && !custom_request) return res.status(400).json({ error: 'سبد خرید خالی است' });

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const byShop = new Map();

    for (const it of items) {
      const qty = parseInt(it.quantity, 10);
      if (!(qty > 0)) throw Object.assign(new Error('تعداد نامعتبر'), { status: 400 });
      const p = (await client.query(
        `SELECT p.*, s.status AS shop_status FROM products p JOIN shops s ON s.id=p.shop_id
         WHERE p.id=$1 FOR UPDATE OF p`, [it.product_id])).rows[0];
      if (!p || !p.is_active || p.shop_status !== 'approved')
        throw Object.assign(new Error('محصول در دسترس نیست'), { status: 400 });
      if (p.stock < qty) throw Object.assign(new Error(`موجودی «${p.name}» کافی نیست`), { status: 400 });
      await client.query('UPDATE products SET stock = stock - $1 WHERE id=$2', [qty, p.id]);
      if (!byShop.has(p.shop_id)) byShop.set(p.shop_id, []);
      byShop.get(p.shop_id).push({ p, qty });
    }
    if (custom_request) {
      const s = (await client.query("SELECT id FROM shops WHERE id=$1 AND status='approved'", [custom_request.shop_id])).rows[0];
      if (!s) throw Object.assign(new Error('فروشگاه نامعتبر است'), { status: 400 });
      if (!byShop.has(s.id)) byShop.set(s.id, []);
    }

    const created = [];
    for (const [shopId, lines] of byShop) {
      const shop = (await client.query('SELECT * FROM shops WHERE id=$1', [shopId])).rows[0];
      const subtotal = lines.reduce((a, l) => a + Number(l.p.price_toman) * l.qty, 0);
      const commission = Math.round((subtotal * Number(shop.commission_percent)) / 100);
      const isCustom = custom_request && Number(custom_request.shop_id) === shopId;
      const o = (await client.query(
        `INSERT INTO orders(customer_id,shop_id,delivery_address,delivery_time,subtotal_toman,
           commission_percent,commission_toman,seller_amount_toman,custom_request,note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [req.user.id, shopId, delivery_address, delivery_time || null, subtotal,
         shop.commission_percent, commission, subtotal - commission,
         isCustom ? JSON.stringify(custom_request) : null, note || null])).rows[0];
      for (const l of lines) {
        await client.query('INSERT INTO order_items(order_id,product_id,name,unit_price_toman,quantity) VALUES ($1,$2,$3,$4,$5)',
          [o.id, l.p.id, l.p.name, l.p.price_toman, l.qty]);
      }
      created.push(o);
    }
    await client.query('COMMIT');
    for (const o of created) await notify((await db.query('SELECT owner_id FROM shops WHERE id=$1', [o.shop_id])).rows[0].owner_id,
      'سفارش جدید', `سفارش شماره ${o.id} دریافت شد`);
    res.json({ orders: created });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(e.status || 500).json({ error: e.status ? e.message : 'خطا در ثبت سفارش' });
  } finally { client.release(); }
}));

router.get('/orders', wrap(async (req, res) => {
  const { rows } = await db.query(
    `SELECT o.*, s.name AS shop_name,
       (SELECT json_agg(oi) FROM order_items oi WHERE oi.order_id=o.id) AS items
     FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.customer_id=$1 ORDER BY o.id DESC`, [req.user.id]);
  res.json(rows);
}));

router.get('/orders/:id', wrap(async (req, res) => {
  const o = (await db.query(
    `SELECT o.*, s.name AS shop_name, (SELECT json_agg(oi) FROM order_items oi WHERE oi.order_id=o.id) AS items
     FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.id=$1 AND o.customer_id=$2`, [req.params.id, req.user.id])).rows[0];
  if (!o) return res.status(404).json({ error: 'سفارش یافت نشد' });
  res.json(o);
}));

// Payment
router.post('/orders/:id/pay', wrap(async (req, res) => {
  const o = (await db.query('SELECT * FROM orders WHERE id=$1 AND customer_id=$2', [req.params.id, req.user.id])).rows[0];
  if (!o) return res.status(404).json({ error: 'سفارش یافت نشد' });
  if (o.payment_status === 'paid') return res.status(400).json({ error: 'قبلاً پرداخت شده است' });
  const { authority, payUrl } = await requestPayment({ orderId: o.id, amountToman: Number(o.subtotal_toman) });
  await db.query('INSERT INTO payments(order_id,amount_toman,authority) VALUES ($1,$2,$3)', [o.id, o.subtotal_toman, authority]);
  res.json({ payUrl });
}));

router.post('/orders/:id/cancel', wrap(async (req, res) => {
  const r = await db.query(
    "UPDATE orders SET status='cancelled' WHERE id=$1 AND customer_id=$2 AND status='new' RETURNING id", [req.params.id, req.user.id]);
  if (!r.rows[0]) return res.status(400).json({ error: 'امکان لغو این سفارش وجود ندارد' });
  res.json({ ok: true });
}));

router.post('/orders/:id/review', wrap(async (req, res) => {
  const { rating, comment } = req.body;
  const o = (await db.query("SELECT * FROM orders WHERE id=$1 AND customer_id=$2 AND status='completed'", [req.params.id, req.user.id])).rows[0];
  if (!o) return res.status(400).json({ error: 'فقط سفارش تکمیل‌شده قابل امتیازدهی است' });
  await db.query('INSERT INTO reviews(order_id,shop_id,customer_id,rating,comment) VALUES ($1,$2,$3,$4,$5)',
    [o.id, o.shop_id, req.user.id, rating, comment || null]);
  await db.query(
    `UPDATE shops SET rating_count=(SELECT count(*) FROM reviews WHERE shop_id=$1),
       rating_avg=(SELECT round(avg(rating),2) FROM reviews WHERE shop_id=$1) WHERE id=$1`, [o.shop_id]);
  res.json({ ok: true });
}));

router.post('/complaints', wrap(async (req, res) => {
  const { shop_id, order_id, text } = req.body;
  if (!text) return res.status(400).json({ error: 'متن شکایت الزامی است' });
  await db.query('INSERT INTO complaints(reporter_id,shop_id,order_id,text) VALUES ($1,$2,$3,$4)',
    [req.user.id, shop_id || null, order_id || null, text]);
  res.json({ ok: true });
}));

module.exports = router;
