require('./env');
const express = require('express');
if (!process.env.JWT_SECRET) { console.error('JWT_SECRET is required (see .env.example)'); process.exit(1); }

const app = express();
const upload = require('./routes/upload');
app.use((req, res, next) => { // CORS first (apps load from file:// so origin is null)
  res.header('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use('/uploads', express.static(upload.dir, { maxAge: '7d' }));
app.post('/api/upload', express.json({ limit: '8mb' }), ...upload); // before the 1mb global parser
app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/public'));
app.use('/api/customer', require('./routes/customer'));
app.use('/api/seller', require('./routes/seller'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/payments', require('./routes/payments'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'خطای داخلی سرور' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Moshkat API listening on :${port}`));
