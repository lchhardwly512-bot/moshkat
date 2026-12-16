// Gateway callback (public URL, called by the browser after payment)
const router = require('express').Router();
const db = require('../db');
const { wrap } = require('../auth');
const { verifyPayment } = require('../services/payment');
const { notify } = require('../notify');

router.get('/callback', wrap(async (req, res) => {
  const { Authority, Status } = req.query;
  const p = (await db.query('SELECT * FROM payments WHERE authority=$1', [Authority])).rows[0];
  if (!p || p.status !== 'pending') return res.status(400).send('پرداخت نامعتبر');
  if (Status !== 'OK') {
    await db.query("UPDATE payments SET status='failed' WHERE id=$1", [p.id]);
    await db.query("UPDATE orders SET payment_status='failed' WHERE id=$1", [p.order_id]);
    return res.send('پرداخت ناموفق بود');
  }
  const v = await verifyPayment({ authority: Authority, amountToman: Number(p.amount_toman) });
  if (!v.ok) {
    await db.query("UPDATE payments SET status='failed' WHERE id=$1", [p.id]);
    return res.send('تأیید پرداخت ناموفق بود');
  }
  await db.query("UPDATE payments SET status='success', ref_id=$2 WHERE id=$1", [p.id, v.refId]);
  await db.query("UPDATE orders SET payment_status='paid' WHERE id=$1", [p.order_id]);
  const o = (await db.query('SELECT customer_id FROM orders WHERE id=$1', [p.order_id])).rows[0];
  await notify(o.customer_id, 'پرداخت موفق', `پرداخت سفارش ${p.order_id} با موفقیت انجام شد`);
  res.send('پرداخت با موفقیت انجام شد. می‌توانید به اپلیکیشن بازگردید.');
}));

module.exports = router;
