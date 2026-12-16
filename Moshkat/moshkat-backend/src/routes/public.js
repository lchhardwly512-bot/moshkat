// Customer-facing browsing (approved shops only)
const router = require('express').Router();
const db = require('../db');
const { authenticate, wrap } = require('../auth');

router.get('/categories', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM categories ORDER BY id')).rows);
}));

router.get('/shops', wrap(async (req, res) => {
  const { city, q } = req.query;
  const { rows } = await db.query(
    `SELECT id,name,description,city,logo_url,rating_avg,rating_count,is_featured
     FROM shops WHERE status='approved'
       AND ($1::text IS NULL OR city = $1)
       AND ($2::text IS NULL OR name ILIKE '%'||$2||'%')
     ORDER BY is_featured DESC, rating_avg DESC`, [city || null, q || null]);
  res.json(rows);
}));

router.get('/shops/:id', wrap(async (req, res) => {
  const shop = (await db.query(
    `SELECT id,name,description,address,city,contact_phone,logo_url,rating_avg,rating_count
     FROM shops WHERE id=$1 AND status='approved'`, [req.params.id])).rows[0];
  if (!shop) return res.status(404).json({ error: 'فروشگاه یافت نشد' });
  const products = (await db.query(
    'SELECT * FROM products WHERE shop_id=$1 AND is_active=true ORDER BY id DESC', [shop.id])).rows;
  const reviews = (await db.query(
    `SELECT r.rating,r.comment,r.created_at,u.name FROM reviews r JOIN users u ON u.id=r.customer_id
     WHERE r.shop_id=$1 ORDER BY r.id DESC LIMIT 30`, [shop.id])).rows;
  res.json({ shop, products, reviews });
}));

router.get('/products', wrap(async (req, res) => {
  const { q, category_id, min_price, max_price, shop_id } = req.query;
  const { rows } = await db.query(
    `SELECT p.*, s.name AS shop_name FROM products p JOIN shops s ON s.id=p.shop_id
     WHERE p.is_active=true AND s.status='approved'
       AND ($1::text IS NULL OR p.name ILIKE '%'||$1||'%')
       AND ($2::int IS NULL OR p.category_id=$2)
       AND ($3::bigint IS NULL OR p.price_toman >= $3)
       AND ($4::bigint IS NULL OR p.price_toman <= $4)
       AND ($5::int IS NULL OR p.shop_id=$5)
     ORDER BY p.id DESC LIMIT 100`,
    [q || null, category_id || null, min_price || null, max_price || null, shop_id || null]);
  res.json(rows);
}));

router.get('/notifications', authenticate, wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 50', [req.user.id])).rows);
}));

module.exports = router;
