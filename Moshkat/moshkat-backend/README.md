# Moshkat Backend (مشکات)

Node.js + Express + PostgreSQL API shared by the Customer app, Seller app and Admin panel.

## Run
1. Install Node 18+ and PostgreSQL, create DB: `createdb moshkat`
2. `cp .env.example .env` and edit (JWT_SECRET, DATABASE_URL, ADMIN_PHONE)
3. `npm install`
4. `npm run migrate`
5. `npm start`  -> http://localhost:3000/health

In development the login OTP is printed in the server console.
The phone in ADMIN_PHONE becomes admin on first login (`as` = "customer").

## Auth
POST /api/auth/request-otp {phone}
POST /api/auth/verify-otp  {phone, code, name?, as: "customer"|"seller"} -> {token}
Send `Authorization: Bearer <token>` afterwards.

## Customer (/api/customer)
addresses, orders (create/list/get/cancel/pay/review), complaints
Public browsing: GET /api/shops, /api/shops/:id, /api/products?q=&category_id=&min_price=&max_price=, /api/categories, /api/notifications

## Seller (/api/seller)
POST/GET /shop (register, status pending until admin approves)
After approval: products CRUD, orders list, POST /orders/:id/status, GET /reports

## Admin (/api/admin)
stats, shops (+review/commission/featured), users (+block), orders, categories, complaints, finance, settlements

## Business rules implemented
- Seller can't operate until admin approves the shop; all seller queries are scoped to their own shop
- Prices come from the DB; commission computed server-side per order and stored
- Orders are split per shop; stock is reserved in a transaction and restored on rejection
- Payment adapter in src/services/payment.js (dev fake gateway included; plug in ZarinPal etc.)
- SMS adapter in src/services/sms.js (plug in Kavenegar etc.)
- All money in Toman

## Not yet included
Image upload endpoint/storage, FCM push, rate limiting/helmet hardening, automated tests.
