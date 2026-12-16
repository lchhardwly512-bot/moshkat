// Payment gateway adapter. Replace the bodies with real calls to your gateway
// (e.g. ZarinPal v4: /pg/v4/payment/request.json and /verify.json).
// Amounts in the DB are Toman; some gateways need Rial (x10) - convert here.
async function requestPayment({ orderId, amountToman }) {
  if (!process.env.PAYMENT_MERCHANT_ID) {
    // Dev mode: fake gateway
    const authority = `DEV-${orderId}-${Date.now()}`;
    return { authority, payUrl: `${process.env.PAYMENT_CALLBACK_URL}?Authority=${authority}&Status=OK&dev=1` };
  }
  throw new Error('Implement requestPayment for your gateway in src/services/payment.js');
}
async function verifyPayment({ authority, amountToman }) {
  if (authority.startsWith('DEV-')) return { ok: true, refId: `DEVREF-${Date.now()}` };
  throw new Error('Implement verifyPayment for your gateway in src/services/payment.js');
}
module.exports = { requestPayment, verifyPayment };
