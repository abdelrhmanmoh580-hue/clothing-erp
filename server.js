// نظام ERP لمحل ملابس — خادم Express + SQLite
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const crypto = require('crypto');
const { db, tx } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const fs = require('fs');
function loadJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const secretPath = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), '.jwt-secret');
  try { return fs.readFileSync(secretPath, 'utf8').trim(); } catch (e) {}
  const secret = crypto.randomBytes(32).toString('hex');
  try { fs.mkdirSync(path.dirname(secretPath), { recursive: true }); fs.writeFileSync(secretPath, secret, { mode: 0o600 }); } catch (e) {}
  return secret;
}
const JWT_SECRET = loadJwtSecret();
app.set('trust proxy', 1);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- أدوات مساعدة ----------
function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function setAuthCookie(res, user) {
  res.cookie('token', signToken(user), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

// ---------- حماية المسارات ----------
function auth(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT id, username, role, active FROM users WHERE id = ?').get(payload.id);
    if (!user || !user.active) return res.status(401).json({ error: 'الحساب غير متاح' });
    req.user = user;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'انتهت الجلسة، سجّل الدخول من جديد' });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'هذا القسم متاح للمدير فقط' });
  }
  next();
}

// تشكيل صنف للعرض — الكاشير لا يرى سعر الشراء أبداً
function variantView(v, role) {
  const out = {
    id: v.id,
    product_id: v.product_id,
    product_name: v.product_name || '',
    category: v.category || '',
    size: v.size,
    color: v.color,
    sku: v.sku,
    sale_price: v.sale_price,
    quantity: v.quantity,
    low_stock_threshold: v.low_stock_threshold,
    low_stock: v.quantity <= v.low_stock_threshold,
  };
  if (role === 'admin') out.purchase_price = v.purchase_price;
  return out;
}

const VARIANT_SELECT = `
  SELECT v.*, p.name AS product_name, p.category AS category
  FROM variants v JOIN products p ON p.id = v.product_id
`;

// ---------- الإعداد الأول والمصادقة ----------
app.get('/api/setup/status', (req, res) => {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  res.json({ needsSetup: count === 0 });
});

app.post('/api/setup', (req, res) => {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (count > 0) return res.status(400).json({ error: 'تم إعداد النظام من قبل' });
  const { username, password } = req.body || {};
  if (!username || !password || password.length < 6) {
    return res.status(400).json({ error: 'ادخل اسم مستخدم وكلمة مرور (6 أحرف على الأقل)' });
  }
  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')")
    .run(username.trim(), hash);
  const user = { id: info.lastInsertRowid, username: username.trim(), role: 'admin' };
  setAuthCookie(res, user);
  res.json({ user });
});

const loginAttempts = new Map();
app.post('/api/login', (req, res) => {
  const key = (req.ip || '') + '|' + ((req.body && req.body.username) || '');
  const now = Date.now();
  const rec = loginAttempts.get(key) || { count: 0, until: 0 };
  if (rec.until > now) return res.status(429).json({ error: 'محاولات كثيرة، انتظر 5 دقائق ثم حاول من جديد' });
  const { username, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get((username || '').trim());
  if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
    rec.count += 1;
    if (rec.count >= 8) { rec.until = now + 5 * 60 * 1000; rec.count = 0; }
    loginAttempts.set(key, rec);
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  }
  loginAttempts.delete(key);
  if (!user.active) return res.status(403).json({ error: 'هذا الحساب معطّل، راجع المدير' });
  setAuthCookie(res, user);
  res.json({ user: { id: user.id, username: user.username, role: user.role } });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ user: req.user });
});

// ---------- إدارة المستخدمين (مدير فقط) ----------
app.get('/api/users', auth, adminOnly, (req, res) => {
  const users = db.prepare('SELECT id, username, role, active, created_at FROM users ORDER BY id').all();
  res.json({ users });
});

app.post('/api/users', auth, adminOnly, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password || password.length < 6) {
    return res.status(400).json({ error: 'ادخل اسم مستخدم وكلمة مرور (6 أحرف على الأقل)' });
  }
  try {
    const hash = bcrypt.hashSync(password, 10);
    const info = db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'cashier')")
      .run(username.trim(), hash);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'اسم المستخدم موجود من قبل' });
  }
});

app.patch('/api/users/:id/active', auth, adminOnly, (req, res) => {
  const { active } = req.body || {};
  if (Number(req.params.id) === req.user.id && !active) {
    return res.status(400).json({ error: 'لا يمكنك تعطيل حسابك أنت' });
  }
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, req.params.id);
  res.json({ ok: true });
});

app.post('/api/users/:id/reset-password', auth, adminOnly, (req, res) => {
  const { password } = req.body || {};
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(bcrypt.hashSync(password, 10), req.params.id);
  res.json({ ok: true });
});

// ---------- المنتجات والمخزون ----------
app.get('/api/products', auth, (req, res) => {
  const products = db.prepare('SELECT * FROM products ORDER BY name').all();
  const variants = db.prepare(VARIANT_SELECT + ' ORDER BY p.name, v.size, v.color').all();
  const byProduct = {};
  for (const v of variants) {
    (byProduct[v.product_id] = byProduct[v.product_id] || []).push(variantView(v, req.user.role));
  }
  res.json({
    products: products.map(p => ({ ...p, variants: byProduct[p.id] || [] })),
  });
});

// قائمة مسطّحة بالأصناف (للبحث في نقطة البيع والمخزون)
app.get('/api/variants', auth, (req, res) => {
  const q = (req.query.q || '').trim();
  let rows;
  if (q) {
    rows = db.prepare(VARIANT_SELECT + ' WHERE p.name LIKE ? OR v.sku LIKE ? ORDER BY p.name')
      .all('%' + q + '%', '%' + q + '%');
  } else {
    rows = db.prepare(VARIANT_SELECT + ' ORDER BY p.name, v.size, v.color').all();
  }
  res.json({ variants: rows.map(v => variantView(v, req.user.role)) });
});

app.get('/api/inventory/low-stock', auth, (req, res) => {
  const rows = db.prepare(VARIANT_SELECT + ' WHERE v.quantity <= v.low_stock_threshold ORDER BY v.quantity').all();
  res.json({ variants: rows.map(v => variantView(v, req.user.role)) });
});

app.post('/api/products', auth, adminOnly, (req, res) => {
  const { name, category, variants } = req.body || {};
  if (!name || !Array.isArray(variants) || variants.length === 0) {
    return res.status(400).json({ error: 'ادخل اسم المنتج وصنفاً واحداً على الأقل (مقاس/لون)' });
  }
  try {
    const productId = tx(() => {
      const info = db.prepare('INSERT INTO products (name, category) VALUES (?, ?)').run(name.trim(), category || '');
      const pid = info.lastInsertRowid;
      const ins = db.prepare(`INSERT INTO variants
        (product_id, size, color, sku, purchase_price, sale_price, quantity, low_stock_threshold)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const v of variants) {
        if (!v.sku) throw new Error('كل صنف يحتاج كود/باركود');
        ins.run(pid, v.size || '', v.color || '', String(v.sku).trim(),
          Number(v.purchase_price) || 0, Number(v.sale_price) || 0,
          parseInt(v.quantity) || 0, parseInt(v.low_stock_threshold) || 5);
      }
      return pid;
    });
    res.json({ id: productId });
  } catch (e) {
    res.status(400).json({ error: 'خطأ في الحفظ: ' + (e.message.includes('UNIQUE') ? 'كود/باركود مكرر' : e.message) });
  }
});

app.post('/api/products/:id/variants', auth, adminOnly, (req, res) => {
  const v = req.body || {};
  if (!v.sku) return res.status(400).json({ error: 'ادخل الكود/الباركود' });
  try {
    const info = db.prepare(`INSERT INTO variants
      (product_id, size, color, sku, purchase_price, sale_price, quantity, low_stock_threshold)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.params.id, v.size || '', v.color || '', String(v.sku).trim(),
        Number(v.purchase_price) || 0, Number(v.sale_price) || 0,
        parseInt(v.quantity) || 0, parseInt(v.low_stock_threshold) || 5);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'كود/باركود مكرر' });
  }
});

app.patch('/api/variants/:id', auth, adminOnly, (req, res) => {
  const v = db.prepare('SELECT * FROM variants WHERE id = ?').get(req.params.id);
  if (!v) return res.status(404).json({ error: 'الصنف غير موجود' });
  const b = req.body || {};
  for (const k of ['purchase_price','sale_price','quantity','low_stock_threshold']) {
    if (b[k] !== undefined && Number(b[k]) < 0) return res.status(400).json({ error: 'لا يمكن إدخال قيم سالبة' });
  }
  db.prepare(`UPDATE variants SET size = ?, color = ?, purchase_price = ?, sale_price = ?,
    quantity = ?, low_stock_threshold = ? WHERE id = ?`)
    .run(
      b.size !== undefined ? b.size : v.size,
      b.color !== undefined ? b.color : v.color,
      b.purchase_price !== undefined ? Number(b.purchase_price) : v.purchase_price,
      b.sale_price !== undefined ? Number(b.sale_price) : v.sale_price,
      b.quantity !== undefined ? parseInt(b.quantity) : v.quantity,
      b.low_stock_threshold !== undefined ? parseInt(b.low_stock_threshold) : v.low_stock_threshold,
      v.id
    );
  res.json({ ok: true });
});

app.delete('/api/variants/:id', auth, adminOnly, (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS c FROM sale_items WHERE variant_id = ?').get(req.params.id).c;
  if (used > 0) return res.status(400).json({ error: 'لا يمكن حذف صنف له مبيعات سابقة، صفّر كميته بدلاً من الحذف' });
  db.prepare('DELETE FROM purchase_items WHERE variant_id = ?').run(req.params.id);
  db.prepare('DELETE FROM variants WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.delete('/api/products/:id', auth, adminOnly, (req, res) => {
  const used = db.prepare(`SELECT COUNT(*) AS c FROM sale_items si JOIN variants v ON v.id = si.variant_id WHERE v.product_id = ?`).get(req.params.id).c;
  if (used > 0) return res.status(400).json({ error: 'لا يمكن حذف منتج له مبيعات سابقة' });
  db.prepare('DELETE FROM purchase_items WHERE variant_id IN (SELECT id FROM variants WHERE product_id = ?)').run(req.params.id);
  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- الموردون (مدير فقط) ----------
app.get('/api/suppliers', auth, adminOnly, (req, res) => {
  res.json({ suppliers: db.prepare('SELECT * FROM suppliers ORDER BY name').all() });
});

app.post('/api/suppliers', auth, adminOnly, (req, res) => {
  const { name, phone, notes } = req.body || {};
  if (!name) return res.status(400).json({ error: 'ادخل اسم المورد' });
  const info = db.prepare('INSERT INTO suppliers (name, phone, notes) VALUES (?, ?, ?)')
    .run(name.trim(), phone || '', notes || '');
  res.json({ id: info.lastInsertRowid });
});

app.delete('/api/suppliers/:id', auth, adminOnly, (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS c FROM purchases WHERE supplier_id = ?').get(req.params.id).c;
  if (used > 0) return res.status(400).json({ error: 'لا يمكن حذف مورد له فواتير شراء' });
  db.prepare('DELETE FROM suppliers WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- العملاء ----------
app.get('/api/customers', auth, (req, res) => {
  res.json({ customers: db.prepare('SELECT * FROM customers ORDER BY name').all() });
});

app.post('/api/customers', auth, (req, res) => {
  const { name, phone, notes } = req.body || {};
  if (!name) return res.status(400).json({ error: 'ادخل اسم العميل' });
  const info = db.prepare('INSERT INTO customers (name, phone, notes) VALUES (?, ?, ?)')
    .run(name.trim(), phone || '', notes || '');
  res.json({ id: info.lastInsertRowid });
});

app.delete('/api/customers/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- نقطة البيع: المبيعات والمرتجعات ----------
app.post('/api/sales', auth, (req, res) => {
  const { items, discount, payment_method, customer_id } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'السلة فارغة' });
  }
  try {
    const saleId = tx(() => {
      let subtotal = 0;
      const prepared = [];
      const ids = [...new Set(items.map(it => Number(it.variant_id)))];
      const placeholders = ids.map(() => '?').join(',');
      const variantMap = new Map(
        db.prepare(`SELECT * FROM variants WHERE id IN (${placeholders})`).all(...ids).map(v => [v.id, v])
      );
      const reserved = new Map();
      for (const it of items) {
        const v = variantMap.get(Number(it.variant_id));
        if (!v) throw new Error('صنف غير موجود');
        const qty = parseInt(it.qty) || 0;
        if (qty <= 0) throw new Error('كمية غير صحيحة');
        const alreadyReserved = reserved.get(v.id) || 0;
        if (v.quantity - alreadyReserved < qty) throw new Error(`المخزون لا يكفي: ${v.sku} المتاح ${v.quantity - alreadyReserved}`);
        reserved.set(v.id, alreadyReserved + qty);
        subtotal += v.sale_price * qty;
        prepared.push({ v, qty });
      }
      const disc = Math.min(Number(discount) || 0, subtotal);
      const total = subtotal - disc;
      const info = db.prepare(`INSERT INTO sales (user_id, customer_id, discount, total, payment_method)
        VALUES (?, ?, ?, ?, ?)`)
        .run(req.user.id, customer_id || null, disc, total, payment_method === 'card' ? 'card' : 'cash');
      const sid = info.lastInsertRowid;
      const insItem = db.prepare(`INSERT INTO sale_items (sale_id, variant_id, qty, price, purchase_price)
        VALUES (?, ?, ?, ?, ?)`);
      const upd = db.prepare('UPDATE variants SET quantity = quantity - ? WHERE id = ?');
      for (const { v, qty } of prepared) {
        insItem.run(sid, v.id, qty, v.sale_price, v.purchase_price);
        upd.run(qty, v.id);
      }
      return sid;
    });
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    const saleItems = db.prepare(`SELECT si.*, v.sku, v.size, v.color, p.name AS product_name
      FROM sale_items si JOIN variants v ON v.id = si.variant_id JOIN products p ON p.id = v.product_id
      WHERE si.sale_id = ?`).all(saleId);
    const safeItems = req.user.role === 'admin' ? saleItems : saleItems.map(({ purchase_price, ...rest }) => rest);
    res.json({ sale, items: safeItems });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/sales/:id', auth, (req, res) => {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(req.params.id);
  if (!sale) return res.status(404).json({ error: 'الفاتورة غير موجودة' });
  // الكاشير يرى فواتيره فقط
  if (req.user.role !== 'admin' && sale.user_id !== req.user.id) {
    return res.status(403).json({ error: 'لا يمكنك عرض فواتير غيرك' });
  }
  const items = db.prepare(`SELECT si.*, v.sku, v.size, v.color, p.name AS product_name
    FROM sale_items si JOIN variants v ON v.id = si.variant_id JOIN products p ON p.id = v.product_id
    WHERE si.sale_id = ?`).all(sale.id);
  const returned = db.prepare(`SELECT ri.sale_item_id, SUM(ri.qty) AS q FROM return_items ri
    JOIN returns r ON r.id = ri.return_id WHERE r.sale_id = ? GROUP BY ri.sale_item_id`).all(sale.id);
  const returnedMap = {};
  for (const r of returned) returnedMap[r.sale_item_id] = r.q;
  const safe = items.map(i => {
    const { purchase_price, ...rest } = i;
    return { ...(req.user.role === 'admin' ? i : rest), returned_qty: returnedMap[i.id] || 0 };
  });
  res.json({ sale, items: safe });
});

app.post('/api/returns', auth, (req, res) => {
  const { sale_id, items } = req.body || {};
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(sale_id);
  if (!sale) return res.status(404).json({ error: 'الفاتورة غير موجودة' });
  if (req.user.role !== 'admin' && sale.user_id !== req.user.id) {
    return res.status(403).json({ error: 'لا يمكنك عمل مرتجع لفاتورة غيرك' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'اختر صنفاً واحداً على الأقل للمرتجع' });
  }
  try {
    const returnId = tx(() => {
      let total = 0;
      const info = db.prepare('INSERT INTO returns (sale_id, user_id, total) VALUES (?, ?, 0)')
        .run(sale.id, req.user.id);
      const rid = info.lastInsertRowid;
      const ins = db.prepare(`INSERT INTO return_items (return_id, sale_item_id, variant_id, qty, price, purchase_price)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const upd = db.prepare('UPDATE variants SET quantity = quantity + ? WHERE id = ?');
      for (const it of items) {
        const si = db.prepare('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?').get(it.sale_item_id, sale.id);
        if (!si) throw new Error('بند فاتورة غير موجود');
        const qty = parseInt(it.qty) || 0;
        const already = db.prepare(`SELECT COALESCE(SUM(ri.qty),0) AS q FROM return_items ri
          JOIN returns r ON r.id = ri.return_id WHERE ri.sale_item_id = ?`).get(si.id).q;
        if (qty <= 0 || already + qty > si.qty) throw new Error('كمية المرتجع أكبر من المباع');
        ins.run(rid, si.id, si.variant_id, qty, si.price, si.purchase_price);
        upd.run(qty, si.variant_id);
        total += si.price * qty;
      }
      db.prepare('UPDATE returns SET total = ? WHERE id = ?').run(total, rid);
      return rid;
    });
    res.json({ id: returnId });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- المشتريات (مدير فقط) ----------
app.get('/api/purchases', auth, adminOnly, (req, res) => {
  const purchases = db.prepare(`SELECT pu.*, s.name AS supplier_name FROM purchases pu
    JOIN suppliers s ON s.id = pu.supplier_id ORDER BY pu.id DESC LIMIT 100`).all();
  res.json({ purchases });
});

app.post('/api/purchases', auth, adminOnly, (req, res) => {
  const { supplier_id, items } = req.body || {};
  if (!supplier_id || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'اختر المورد وصنفاً واحداً على الأقل' });
  }
  try {
    const purchaseId = tx(() => {
      let total = 0;
      for (const it of items) total += (Number(it.cost) || 0) * (parseInt(it.qty) || 0);
      const info = db.prepare('INSERT INTO purchases (supplier_id, user_id, total) VALUES (?, ?, ?)')
        .run(supplier_id, req.user.id, total);
      const pid = info.lastInsertRowid;
      const ins = db.prepare('INSERT INTO purchase_items (purchase_id, variant_id, qty, cost) VALUES (?, ?, ?, ?)');
      const upd = db.prepare('UPDATE variants SET quantity = quantity + ?, purchase_price = ? WHERE id = ?');
      for (const it of items) {
        const qty = parseInt(it.qty) || 0;
        if (qty <= 0) continue;
        ins.run(pid, it.variant_id, qty, Number(it.cost) || 0);
        upd.run(qty, Number(it.cost) || 0, it.variant_id);
      }
      return pid;
    });
    res.json({ id: purchaseId });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- التقارير (مدير فقط) ----------
// created_at محفوظ بتوقيت UTC (datetime('now'))، لكن يوم المحل هو يوم القاهرة.
// بنحوّل حدود اليوم/الشهر بتوقيت Africa/Cairo (شامل التوقيت الصيفي) لمدى UTC،
// عشان بيعة الساعة 1 الفجر في مصر ما تتحسبش على اليوم اللي قبله.
const SHOP_TZ = 'Africa/Cairo';
const cairoFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHOP_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function cairoParts(date) {
  const p = {};
  for (const part of cairoFmt.formatToParts(date)) p[part.type] = Number(part.value);
  return p;
}
function cairoOffsetMs(date) {
  const p = cairoParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
// لحظة منتصف الليل بتوقيت القاهرة في تاريخ معين، كـ UTC
function cairoMidnightUtcMs(year, month, day) {
  const guess = Date.UTC(year, month - 1, day);
  let start = guess - cairoOffsetMs(new Date(guess));
  const refined = guess - cairoOffsetMs(new Date(start));
  if (refined !== start) start = refined;
  return start;
}
function sqliteUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}
function cairoDateString(date) {
  const p = cairoParts(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
function rangeFilter(query) {
  const { from, to, period } = query;
  const dayMs = 24 * 60 * 60 * 1000;
  const parseDay = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? { y: +m[1], mo: +m[2], d: +m[3] } : null;
  };
  let startMs = null;
  let endMs = null;
  if (from && to && parseDay(from) && parseDay(to)) {
    const f = parseDay(from);
    const t = parseDay(to);
    startMs = cairoMidnightUtcMs(f.y, f.mo, f.d);
    const afterTo = new Date(Date.UTC(t.y, t.mo - 1, t.d) + dayMs);
    endMs = cairoMidnightUtcMs(afterTo.getUTCFullYear(), afterTo.getUTCMonth() + 1, afterTo.getUTCDate());
  } else if (period === 'month') {
    const now = cairoParts(new Date());
    startMs = cairoMidnightUtcMs(now.year, now.month, 1);
    const next = now.month === 12 ? { y: now.year + 1, mo: 1 } : { y: now.year, mo: now.month + 1 };
    endMs = cairoMidnightUtcMs(next.y, next.mo, 1);
  } else if (period === 'day' || !period) {
    const now = cairoParts(new Date());
    startMs = cairoMidnightUtcMs(now.year, now.month, now.day);
    const after = new Date(Date.UTC(now.year, now.month - 1, now.day) + dayMs);
    endMs = cairoMidnightUtcMs(after.getUTCFullYear(), after.getUTCMonth() + 1, after.getUTCDate());
  } else {
    return { sql: '1=1', params: [] };
  }
  return {
    sql: 's.created_at >= ? AND s.created_at < ?',
    params: [sqliteUtc(startMs), sqliteUtc(endMs)],
  };
}

app.get('/api/reports/summary', auth, adminOnly, (req, res) => {
  const f = rangeFilter(req.query);
  const salesAgg = db.prepare(`
    SELECT COUNT(DISTINCT s.id) AS invoices, COALESCE(SUM(s.total),0) AS revenue,
           COALESCE(SUM(s.discount),0) AS discounts
    FROM sales s WHERE ${f.sql}`).get(...f.params);
  const costAgg = db.prepare(`
    SELECT COALESCE(SUM(si.qty * si.purchase_price),0) AS cost, COALESCE(SUM(si.qty),0) AS units
    FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${f.sql}`).get(...f.params);
  const rf = rangeFilter(req.query);
  const retWhere = rf.sql.replace(/s\.created_at/g, 'r.created_at');
  const retAgg = db.prepare(`
    SELECT COALESCE(SUM(r.total),0) AS refunds
    FROM returns r WHERE ${retWhere}`).get(...rf.params);
  const retCost = db.prepare(`
    SELECT COALESCE(SUM(ri.qty * ri.purchase_price),0) AS returned_cost
    FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ${retWhere}`).get(...rf.params);
  retAgg.returned_cost = retCost.returned_cost;
  const revenue = salesAgg.revenue - retAgg.refunds;
  const cost = costAgg.cost - retAgg.returned_cost;
  res.json({
    invoices: salesAgg.invoices,
    units: costAgg.units,
    revenue,
    cost,
    profit: revenue - cost,
    discounts: salesAgg.discounts,
    refunds: retAgg.refunds,
  });
});

app.get('/api/reports/top-items', auth, adminOnly, (req, res) => {
  const f = rangeFilter(req.query);
  const rows = db.prepare(`
    SELECT p.name AS product_name, v.size, v.color, v.sku,
           SUM(si.qty) AS units, SUM(si.qty * si.price) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN variants v ON v.id = si.variant_id
    JOIN products p ON p.id = v.product_id
    WHERE ${f.sql}
    GROUP BY si.variant_id ORDER BY units DESC LIMIT 10`).all(...f.params);
  res.json({ items: rows });
});

app.get('/api/reports/by-cashier', auth, adminOnly, (req, res) => {
  const f = rangeFilter(req.query);
  const rows = db.prepare(`
    SELECT u.username, COUNT(s.id) AS invoices, COALESCE(SUM(s.total),0) AS revenue
    FROM sales s JOIN users u ON u.id = s.user_id
    WHERE ${f.sql}
    GROUP BY s.user_id ORDER BY revenue DESC`).all(...f.params);
  res.json({ rows });
});

app.get('/api/reports/daily', auth, adminOnly, (req, res) => {
  // آخر 30 يوم بتوقيت القاهرة، والتجميع بيوم القاهرة مش يوم UTC
  const now = cairoParts(new Date());
  const dayMs = 24 * 60 * 60 * 1000;
  const firstDay = new Date(Date.UTC(now.year, now.month - 1, now.day) - 29 * dayMs);
  const startMs = cairoMidnightUtcMs(
    firstDay.getUTCFullYear(), firstDay.getUTCMonth() + 1, firstDay.getUTCDate());
  const sales = db.prepare(
    'SELECT created_at, total FROM sales WHERE created_at >= ? ORDER BY created_at'
  ).all(sqliteUtc(startMs));
  const byDay = new Map();
  for (const s of sales) {
    const day = cairoDateString(new Date(String(s.created_at).replace(' ', 'T') + 'Z'));
    const row = byDay.get(day) || { day, invoices: 0, revenue: 0 };
    row.invoices += 1;
    row.revenue += Number(s.total) || 0;
    byDay.set(day, row);
  }
  res.json({ rows: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)) });
});

// ---------- إعدادات المحل والنسخ الاحتياطي ----------
db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '')`);
function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { shop_name: 'محل الملابس', shop_phone: '', shop_address: '' };
  for (const r of rows) out[r.key] = r.value;
  return out;
}
app.get('/api/settings', auth, (req, res) => res.json({ settings: getSettings() }));
app.put('/api/settings', auth, adminOnly, (req, res) => {
  const b = req.body || {};
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const k of ['shop_name','shop_phone','shop_address']) {
    if (b[k] !== undefined) up.run(k, String(b[k]).slice(0, 120));
  }
  res.json({ settings: getSettings() });
});
app.get('/api/backup', auth, adminOnly, (req, res) => {
  const { dbPath } = require('./db');
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) {}
  const stamp = new Date().toISOString().slice(0, 10);
  res.download(dbPath, `erp-backup-${stamp}.db`);
});
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Clothing ERP يعمل على المنفذ ${PORT}`);
});
