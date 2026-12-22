// واجهة نظام ERP لمحل الملابس
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
let ME = null;
let cart = []; // {variant_id, label, price, qty, stock}
let puCart = [];
let lastSale = null;
let SETTINGS = {}; // بنود فاتورة الشراء {variant_id, label, qty, cost}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ');
  return data;
}
const fmt = n => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('ar-EG');

// ---------- الدخول والإعداد ----------
async function init() {
  const st = await api('/api/setup/status');
  try {
    const me = await api('/api/me');
    ME = me.user;
    return showApp();
  } catch (e) { /* غير مسجل */ }
  showAuth(st.needsSetup);
}

function showAuth(needsSetup) {
  $('#auth-screen').classList.remove('hidden');
  $('#app').classList.add('hidden');
  $('#auth-title').textContent = needsSetup ? 'إعداد النظام لأول مرة' : 'تسجيل الدخول';
  $('#auth-subtitle').textContent = needsSetup
    ? 'أنشئ حساب المدير (الأدمن) — هو الحساب الرئيسي للنظام'
    : 'ادخل باسم المستخدم وكلمة المرور';
  $('#auth-btn').textContent = needsSetup ? 'إنشاء حساب المدير والدخول' : 'دخول';
  $('#auth-form').onsubmit = async (ev) => {
    ev.preventDefault();
    $('#auth-error').textContent = '';
    const body = { username: $('#auth-username').value, password: $('#auth-password').value };
    try {
      const r = await api(needsSetup ? '/api/setup' : '/api/login', { method: 'POST', body });
      ME = r.user;
      showApp();
    } catch (e) { $('#auth-error').textContent = e.message; }
  };
}

function showApp() {
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#me-name').textContent = ME.username;
  $('#me-role').textContent = ME.role === 'admin' ? 'مدير النظام (أدمن)' : 'كاشير';
  if (ME.role !== 'admin') $$('.admin-only').forEach(el => el.classList.add('hidden'));
  switchView('dashboard');
  loadCustomersSelect();
}

$('#logout-btn').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };

// ---------- التنقل ----------
function switchView(name) {
  $$('.view').forEach(v => v.classList.add('hidden'));
  $('#view-' + name).classList.remove('hidden');
  $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  ({ dashboard: loadDashboard, pos: loadPOS, inventory: loadInventory, products: loadProductsAdmin,
     purchases: loadPurchases, suppliers: loadSuppliers, customers: loadCustomers,
     reports: loadReports, users: loadUsers })[name]?.();
}
$$('.nav-btn').forEach(b => b.onclick = () => switchView(b.dataset.view));

// ---------- نقطة البيع ----------
function renderCart() {
  const box = $('#cart-items');
  if (!cart.length) box.innerHTML = '<p class="muted">السلة فارغة — ابحث عن صنف وأضفه</p>';
  box.innerHTML = cart.map((it, i) => `
    <div class="cart-line">
      <span>${it.label}<br><span class="muted small">${it.price} ج.م</span></span>
      <span>
        <input type="number" min="1" max="${it.stock}" value="${it.qty}" data-cart-qty="${i}">
        <button class="btn small danger" data-cart-del="${i}">✕</button>
      </span>
    </div>`).join('');
  box.querySelectorAll('[data-cart-qty]').forEach(inp => inp.onchange = () => {
    const i = +inp.dataset.cartQty;
    cart[i].qty = Math.max(1, Math.min(parseInt(inp.value) || 1, cart[i].stock));
    renderCart();
  });
  box.querySelectorAll('[data-cart-del]').forEach(b => b.onclick = () => { cart.splice(+b.dataset.cartDel, 1); renderCart(); });
  const subtotal = cart.reduce((s, it) => s + it.price * it.qty, 0);
  const discount = Math.min(Number($('#cart-discount').value) || 0, subtotal);
  $('#cart-total').textContent = fmt(subtotal - discount);
}
$('#cart-discount').oninput = renderCart;

async function loadPOS() { renderCart(); $('#pos-search').focus(); }

$('#pos-search').addEventListener('input', async (e) => {
  const q = e.target.value.trim();
  const box = $('#pos-results');
  if (!q) { box.innerHTML = ''; return; }
  const { variants } = await api('/api/variants?q=' + encodeURIComponent(q));
  box.innerHTML = variants.slice(0, 12).map(v => `
    <div class="result-item ${v.quantity <= 0 ? 'out' : ''}">
      <span><b>${v.product_name}</b> — ${v.size} / ${v.color}
        <span class="meta">باركود: ${v.sku} | المتاح: ${v.quantity}</span></span>
      <span>${fmt(v.sale_price)} ج.م
        <button class="btn small primary" data-add="${v.id}" ${v.quantity <= 0 ? 'disabled' : ''}>إضافة</button></span>
    </div>`).join('') || '<p class="muted">لا توجد نتائج</p>';
  box.querySelectorAll('[data-add]').forEach(b => b.onclick = () => {
    const v = variants.find(x => x.id === +b.dataset.add);
    const ex = cart.find(c => c.variant_id === v.id);
    if (ex) { if (ex.qty < v.quantity) ex.qty++; }
    else cart.push({ variant_id: v.id, label: `${v.product_name} (${v.size}/${v.color})`, price: v.sale_price, qty: 1, stock: v.quantity });
    renderCart();
  });
});

$('#checkout-btn').onclick = async () => {
  $('#sale-done').textContent = '';
  if (!cart.length) return alert('السلة فارغة');
  try {
    const r = await api('/api/sales', {
      method: 'POST',
      body: {
        items: cart.map(c => ({ variant_id: c.variant_id, qty: c.qty })),
        discount: Number($('#cart-discount').value) || 0,
        payment_method: document.querySelector('input[name=pay]:checked').value,
        customer_id: $('#cart-customer').value || null,
      },
    });
    $('#sale-done').textContent = `تم البيع بنجاح ✔ فاتورة رقم ${r.sale.id} — الإجمالي ${fmt(r.sale.total)} ج.م`;
    lastSale = r;
    $('#print-receipt-btn').classList.remove('hidden');
    cart = [];
    $('#cart-discount').value = 0;
    renderCart();
  } catch (e) { alert(e.message); }
};

// المرتجعات
$('#return-load').onclick = async () => {
  const id = $('#return-sale-id').value;
  const box = $('#return-box');
  box.innerHTML = '';
  if (!id) return;
  try {
    const { sale, items } = await api('/api/sales/' + id);
    box.innerHTML = `<p>فاتورة ${sale.id} — إجمالي ${fmt(sale.total)} ج.م — ${sale.created_at}</p>` +
      items.map(i => {
        const avail = i.qty - i.returned_qty;
        return `<div class="cart-line"><span>${i.product_name} (${i.size}/${i.color}) — مباع ${i.qty}${i.returned_qty ? `، مُرتجع ${i.returned_qty}` : ''}</span>
        <span><input type="number" min="0" max="${avail}" value="0" id="ret-${i.id}" ${avail <= 0 ? 'disabled' : ''}></span></div>`;
      }).join('') +
      `<button class="btn primary w100" id="ret-submit" style="margin-top:8px">تنفيذ المرتجع (إرجاع للمخزون)</button>`;
    $('#ret-submit').onclick = async () => {
      const chosen = items.map(i => ({ sale_item_id: i.id, qty: parseInt(document.getElementById('ret-' + i.id)?.value) || 0 })).filter(x => x.qty > 0);
      if (!chosen.length) return alert('ادخل كمية مرتجع واحدة على الأقل');
      try {
        await api('/api/returns', { method: 'POST', body: { sale_id: sale.id, items: chosen } });
        alert('تم تنفيذ المرتجع ورجعت الكميات للمخزون ✔');
        $('#return-load').click();
      } catch (e) { alert(e.message); }
    };
  } catch (e) { box.innerHTML = `<p class="error">${e.message}</p>`; }
};

// ---------- المخزون ----------
async function renderInventory(q = '') {
  const { variants } = await api('/api/variants' + (q ? '?q=' + encodeURIComponent(q) : ''));
  const isAdmin = ME.role === 'admin';
  $('#inv-table').innerHTML = `<thead><tr><th>المنتج</th><th>المقاس</th><th>اللون</th><th>الباركود</th>${isAdmin ? '<th>سعر الشراء</th>' : ''}<th>سعر البيع</th><th>الكمية</th><th>الحالة</th></tr></thead>` +
    '<tbody>' + variants.map(v => `<tr>
      <td>${v.product_name}</td><td>${v.size}</td><td>${v.color}</td><td>${v.sku}</td>
      ${isAdmin ? `<td>${fmt(v.purchase_price)}</td>` : ''}
      <td>${fmt(v.sale_price)}</td><td>${v.quantity}</td>
      <td>${v.low_stock ? '<span class="badge">منخفض ⚠</span>' : '<span class="badge ok">متوفر</span>'}</td></tr>`).join('') + '</tbody>';
  const low = variants.filter(v => v.low_stock);
  const alertBox = $('#low-stock-alert');
  if (low.length) {
    alertBox.classList.remove('hidden');
    alertBox.textContent = `⚠ تنبيه: ${low.length} صنف وصل لحد النقص: ` + low.slice(0, 6).map(v => `${v.product_name} (${v.size}/${v.color}): ${v.quantity}`).join('، ');
  } else alertBox.classList.add('hidden');
}
async function loadInventory() { renderInventory(); }
$('#inv-search').addEventListener('input', e => renderInventory(e.target.value.trim()));

// ---------- المنتجات (مدير) ----------
function variantRow() {
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input placeholder="M" class="v-size" size="4"></td>
    <td><input placeholder="أسود" class="v-color" size="7"></td>
    <td><input placeholder="باركود" class="v-sku" size="10"></td>
    <td><input type="number" class="v-buy" value="0" style="width:80px"></td>
    <td><input type="number" class="v-sell" value="0" style="width:80px"></td>
    <td><input type="number" class="v-qty" value="0" style="width:64px"></td>
    <td><input type="number" class="v-low" value="5" style="width:56px"></td>
    <td><button class="btn small danger v-del">✕</button></td>`;
  tr.querySelector('.v-del').onclick = () => tr.remove();
  return tr;
}
$('#p-add-variant').onclick = () => $('#p-variants tbody').appendChild(variantRow());

$('#p-save').onclick = async () => {
  $('#p-error').textContent = '';
  const variants = [...$('#p-variants tbody').querySelectorAll('tr')].map(tr => ({
    size: tr.querySelector('.v-size').value,
    color: tr.querySelector('.v-color').value,
    sku: tr.querySelector('.v-sku').value,
    purchase_price: tr.querySelector('.v-buy').value,
    sale_price: tr.querySelector('.v-sell').value,
    quantity: tr.querySelector('.v-qty').value,
    low_stock_threshold: tr.querySelector('.v-low').value,
  })).filter(v => v.sku);
  try {
    await api('/api/products', { method: 'POST', body: { name: $('#p-name').value, category: $('#p-category').value, variants } });
    $('#p-name').value = ''; $('#p-category').value = '';
    $('#p-variants tbody').innerHTML = ''; $('#p-variants tbody').appendChild(variantRow());
    loadProductsAdmin();
    alert('تم حفظ المنتج ✔');
  } catch (e) { $('#p-error').textContent = e.message; }
};

async function loadProductsAdmin() {
  if (!$('#p-variants tbody').children.length) $('#p-variants tbody').appendChild(variantRow());
  const { products } = await api('/api/products');
  $('#products-list').innerHTML = products.map(p => `
    <div class="product-block">
      <h4>${p.name} <span class="muted small">${p.category || ''}</span>
        <button class="btn small danger" data-del-product="${p.id}">حذف المنتج</button></h4>
      <table class="table"><thead><tr><th>المقاس</th><th>اللون</th><th>الباركود</th><th>شراء</th><th>بيع</th><th>كمية</th><th></th></tr></thead>
      <tbody>${p.variants.map(v => `<tr><td>${v.size}</td><td>${v.color}</td><td>${v.sku}</td>
        <td>${fmt(v.purchase_price)}</td><td>${fmt(v.sale_price)}</td><td>${v.quantity}</td>
        <td><button class="btn small" data-edit-variant="${v.id}">تعديل</button>
            <button class="btn small danger" data-del-variant="${v.id}">حذف</button></td></tr>`).join('')}</tbody></table>
    </div>`).join('') || '<p class="muted">لا توجد منتجات بعد</p>';
  $$('#products-list [data-del-product]').forEach(b => b.onclick = async () => {
    if (confirm('حذف المنتج وكل أصنافه؟')) { await api('/api/products/' + b.dataset.delProduct, { method: 'DELETE' }); loadProductsAdmin(); }
  });
  $$('#products-list [data-del-variant]').forEach(b => b.onclick = async () => {
    if (confirm('حذف هذا الصنف؟')) { await api('/api/variants/' + b.dataset.delVariant, { method: 'DELETE' }); loadProductsAdmin(); }
  });
  $$('#products-list [data-edit-variant]').forEach(b => b.onclick = async () => {
    const id = b.dataset.editVariant;
    const sell = prompt('سعر البيع الجديد (ج.م):');
    if (sell === null) return;
    const buy = prompt('سعر الشراء الجديد (ج.م):');
    if (buy === null) return;
    const qty = prompt('الكمية الحالية في المخزون:');
    if (qty === null) return;
    await api('/api/variants/' + id, { method: 'PATCH', body: { sale_price: Number(sell), purchase_price: Number(buy), quantity: parseInt(qty) } });
    loadProductsAdmin();
  });
}

// ---------- الموردون ----------
async function loadSuppliers() {
  const { suppliers } = await api('/api/suppliers');
  $('#s-table').innerHTML = '<thead><tr><th>الاسم</th><th>الهاتف</th><th></th></tr></thead><tbody>' +
    suppliers.map(s => `<tr><td>${s.name}</td><td>${s.phone || ''}</td>
      <td><button class="btn small danger" data-del-supplier="${s.id}">حذف</button></td></tr>`).join('') + '</tbody>';
  $$('#s-table [data-del-supplier]').forEach(b => b.onclick = async () => {
    if (confirm('حذف المورد؟')) { await api('/api/suppliers/' + b.dataset.delSupplier, { method: 'DELETE' }); loadSuppliers(); }
  });
}
$('#s-add').onclick = async () => {
  try {
    await api('/api/suppliers', { method: 'POST', body: { name: $('#s-name').value, phone: $('#s-phone').value } });
    $('#s-name').value = ''; $('#s-phone').value = ''; loadSuppliers();
  } catch (e) { alert(e.message); }
};

// ---------- العملاء ----------
async function loadCustomers() {
  const { customers } = await api('/api/customers');
  $('#c-table').innerHTML = '<thead><tr><th>الاسم</th><th>الهاتف</th>' + (ME.role === 'admin' ? '<th></th>' : '') + '</tr></thead><tbody>' +
    customers.map(c => `<tr><td>${c.name}</td><td>${c.phone || ''}</td>
      ${ME.role === 'admin' ? `<td><button class="btn small danger" data-del-customer="${c.id}">حذف</button></td>` : ''}</tr>`).join('') + '</tbody>';
  $$('#c-table [data-del-customer]').forEach(b => b.onclick = async () => {
    if (confirm('حذف العميل؟')) { await api('/api/customers/' + b.dataset.delCustomer, { method: 'DELETE' }); loadCustomers(); loadCustomersSelect(); }
  });
}
async function loadCustomersSelect() {
  try {
    const { customers } = await api('/api/customers');
    $('#cart-customer').innerHTML = '<option value="">— بدون عميل —</option>' + customers.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  } catch (e) {}
}
$('#c-add').onclick = async () => {
  try {
    await api('/api/customers', { method: 'POST', body: { name: $('#c-name').value, phone: $('#c-phone').value } });
    $('#c-name').value = ''; $('#c-phone').value = ''; loadCustomers(); loadCustomersSelect();
  } catch (e) { alert(e.message); }
};

// ---------- المشتريات ----------
function renderPuCart() {
  $('#pu-items').innerHTML = puCart.map((it, i) => `
    <div class="cart-line"><span>${it.label}</span>
      <span>كمية <input type="number" min="1" value="${it.qty}" data-pu-qty="${i}" style="width:60px">
      سعر الشراء <input type="number" min="0" step="0.5" value="${it.cost}" data-pu-cost="${i}" style="width:80px">
      <button class="btn small danger" data-pu-del="${i}">✕</button></span></div>`).join('');
  $('#pu-items').querySelectorAll('[data-pu-qty]').forEach(inp => inp.onchange = () => { puCart[+inp.dataset.puQty].qty = parseInt(inp.value) || 1; renderPuCart(); });
  $('#pu-items').querySelectorAll('[data-pu-cost]').forEach(inp => inp.onchange = () => { puCart[+inp.dataset.puCost].cost = Number(inp.value) || 0; renderPuCart(); });
  $('#pu-items').querySelectorAll('[data-pu-del]').forEach(b => b.onclick = () => { puCart.splice(+b.dataset.puDel, 1); renderPuCart(); });
  $('#pu-total').textContent = fmt(puCart.reduce((s, it) => s + it.qty * it.cost, 0));
}

async function loadPurchases() {
  const { suppliers } = await api('/api/suppliers');
  $('#pu-supplier').innerHTML = suppliers.map(s => `<option value="${s.id}">${s.name}</option>`).join('') || '<option value="">— أضف مورداً أولاً —</option>';
  const { purchases } = await api('/api/purchases');
  $('#pu-table').innerHTML = '<thead><tr><th>رقم</th><th>المورد</th><th>الإجمالي</th><th>التاريخ</th></tr></thead><tbody>' +
    purchases.map(p => `<tr><td>${p.id}</td><td>${p.supplier_name}</td><td>${fmt(p.total)} ج.م</td><td>${p.created_at}</td></tr>`).join('') + '</tbody>';
  renderPuCart();
}

$('#pu-search').addEventListener('input', async (e) => {
  const q = e.target.value.trim();
  const box = $('#pu-results');
  if (!q) { box.innerHTML = ''; return; }
  const { variants } = await api('/api/variants?q=' + encodeURIComponent(q));
  box.innerHTML = variants.slice(0, 10).map(v => `
    <div class="result-item"><span><b>${v.product_name}</b> — ${v.size}/${v.color} <span class="meta">باركود: ${v.sku} | الحالي: ${v.quantity}</span></span>
    <button class="btn small primary" data-pu-add="${v.id}">إضافة للفاتورة</button></div>`).join('');
  box.querySelectorAll('[data-pu-add]').forEach(b => b.onclick = () => {
    const v = variants.find(x => x.id === +b.dataset.puAdd);
    if (!puCart.find(c => c.variant_id === v.id))
      puCart.push({ variant_id: v.id, label: `${v.product_name} (${v.size}/${v.color})`, qty: 1, cost: v.purchase_price || 0 });
    renderPuCart();
  });
});

$('#pu-save').onclick = async () => {
  $('#pu-error').textContent = '';
  try {
    await api('/api/purchases', { method: 'POST', body: { supplier_id: $('#pu-supplier').value, items: puCart } });
    puCart = []; loadPurchases();
    alert('تم حفظ فاتورة الشراء وتزويد المخزون ✔');
  } catch (e) { $('#pu-error').textContent = e.message; }
};

// ---------- التقارير ----------
let repQuery = 'period=day';
async function loadReports() { loadReportData(); loadDaily(); }
async function loadReportData() {
  const s = await api('/api/reports/summary?' + repQuery);
  $('#rep-stats').innerHTML = [
    ['إجمالي المبيعات', fmt(s.revenue) + ' ج.م'],
    ['التكلفة', fmt(s.cost) + ' ج.م'],
    ['الربح', fmt(s.profit) + ' ج.م'],
    ['عدد الفواتير', s.invoices],
    ['قطع مباعة', s.units],
    ['الخصومات', fmt(s.discounts) + ' ج.م'],
    ['المرتجعات', fmt(s.refunds) + ' ج.م'],
  ].map(([l, n]) => `<div class="stat"><div class="num">${n}</div><div class="lbl">${l}</div></div>`).join('');
  const top = await api('/api/reports/top-items?' + repQuery);
  $('#rep-top').innerHTML = '<thead><tr><th>الصنف</th><th>قطع</th><th>مبيعات</th></tr></thead><tbody>' +
    top.items.map(i => `<tr><td>${i.product_name} (${i.size}/${i.color})</td><td>${i.units}</td><td>${fmt(i.revenue)} ج.م</td></tr>`).join('') + '</tbody>';
  const bc = await api('/api/reports/by-cashier?' + repQuery);
  $('#rep-cashiers').innerHTML = '<thead><tr><th>الكاشير</th><th>فواتير</th><th>مبيعات</th></tr></thead><tbody>' +
    bc.rows.map(r => `<tr><td>${r.username}</td><td>${r.invoices}</td><td>${fmt(r.revenue)} ج.م</td></tr>`).join('') + '</tbody>';
}
async function loadDaily() {
  const { rows } = await api('/api/reports/daily');
  const max = Math.max(1, ...rows.map(r => r.revenue));
  $('#rep-daily').innerHTML = rows.map(r =>
    `<div class="bar" style="height:${Math.max(3, (r.revenue / max) * 110)}px" data-tip="${r.day}: ${fmt(r.revenue)} ج.م"></div>`).join('') || '<p class="muted">لا توجد مبيعات بعد</p>';
}
$$('.period-btn').forEach(b => b.onclick = () => { repQuery = 'period=' + b.dataset.period; loadReportData(); });
$('#rep-custom').onclick = () => {
  const f = $('#rep-from').value, t = $('#rep-to').value;
  if (!f || !t) return alert('اختر تاريخ البداية والنهاية');
  repQuery = `from=${f}&to=${t}`;
  loadReportData();
};

// ---------- المستخدمون ----------
async function loadUsers() { loadSettings();
  const { users } = await api('/api/users');
  $('#u-table').innerHTML = '<thead><tr><th>المستخدم</th><th>الدور</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>' +
    users.map(u => `<tr><td>${u.username}</td><td>${u.role === 'admin' ? 'مدير' : 'كاشير'}</td>
      <td>${u.active ? '<span class="badge ok">مفعّل</span>' : '<span class="badge">معطّل</span>'}</td>
      <td>
        ${u.id !== ME.id ? `<button class="btn small" data-toggle-user="${u.id}" data-active="${u.active}">${u.active ? 'تعطيل' : 'تفعيل'}</button>` : ''}
        <button class="btn small" data-reset-user="${u.id}">إعادة تعيين كلمة المرور</button>
      </td></tr>`).join('') + '</tbody>';
  $$('#u-table [data-toggle-user]').forEach(b => b.onclick = async () => {
    await api(`/api/users/${b.dataset.toggleUser}/active`, { method: 'PATCH', body: { active: b.dataset.active !== '1' } });
    loadUsers();
  });
  $$('#u-table [data-reset-user]').forEach(b => b.onclick = async () => {
    const pw = prompt('كلمة المرور الجديدة (6 أحرف فأكثر):');
    if (!pw) return;
    try { await api(`/api/users/${b.dataset.resetUser}/reset-password`, { method: 'POST', body: { password: pw } }); alert('تم تغيير كلمة المرور ✔'); }
    catch (e) { alert(e.message); }
  });
}
$('#u-add').onclick = async () => {
  $('#u-error').textContent = '';
  try {
    await api('/api/users', { method: 'POST', body: { username: $('#u-name').value, password: $('#u-pass').value } });
    $('#u-name').value = ''; $('#u-pass').value = ''; loadUsers();
  } catch (e) { $('#u-error').textContent = e.message; }
};

init();

// ---------- طباعة الإيصال وإعدادات المحل ----------
async function loadSettings() {
  try { SETTINGS = (await api('/api/settings')).settings || {}; } catch (e) {}
  if ($('#set-name')) {
    $('#set-name').value = SETTINGS.shop_name || '';
    $('#set-phone').value = SETTINGS.shop_phone || '';
    $('#set-address').value = SETTINGS.shop_address || '';
  }
}
const setSaveBtn = document.getElementById('set-save');
if (setSaveBtn) setSaveBtn.onclick = async () => {
  const r = await api('/api/settings', { method: 'PUT', body: {
    shop_name: $('#set-name').value, shop_phone: $('#set-phone').value, shop_address: $('#set-address').value } });
  SETTINGS = r.settings;
  $('#set-msg').textContent = 'تم الحفظ ✔';
};
$('#print-receipt-btn').onclick = async () => {
  if (!lastSale) return;
  await loadSettings();
  const { sale, items } = lastSale;
  const rows = items.map(i => `<tr><td>${i.product_name} ${i.size}/${i.color}</td><td>${i.qty}</td><td>${fmt(i.price)}</td><td>${fmt(i.price * i.qty)}</td></tr>`).join('');
  $('#receipt').innerHTML = `
    <div class="center"><b>${SETTINGS.shop_name || 'محل الملابس'}</b></div>
    ${SETTINGS.shop_address ? `<div class="center">${SETTINGS.shop_address}</div>` : ''}
    ${SETTINGS.shop_phone ? `<div class="center">${SETTINGS.shop_phone}</div>` : ''}
    <div class="line"></div>
    <div>فاتورة رقم: ${sale.id}</div>
    <div>التاريخ: ${new Date().toLocaleString('ar-EG')}</div>
    <div>الدفع: ${sale.payment_method === 'card' ? 'كارت' : 'نقدي'}</div>
    <div class="line"></div>
    <table><tr><th>الصنف</th><th>كمية</th><th>سعر</th><th>إجمالي</th></tr>${rows}</table>
    <div class="line"></div>
    ${sale.discount ? `<div>خصم: ${fmt(sale.discount)} ج.م</div>` : ''}
    <div><b>الإجمالي: ${fmt(sale.total)} ج.م</b></div>
    <div class="center">شكراً لزيارتكم</div>`;
  window.print();
};

// ---------- لوحة المتابعة والتفاعل ----------
function toast(msg, ok = true) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (ok ? '' : ' err');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 3200);
}
function animateNum(el, target, suffix = '') {
  const t0 = performance.now(), dur = 700;
  function step(now) {
    const p = Math.min(1, (now - t0) / dur);
    el.textContent = fmt(target * (1 - Math.pow(1 - p, 3))) + suffix;
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
async function loadDashboard() {
  await loadSettings();
  $('#dash-title').textContent = `أهلاً بك في ${SETTINGS.shop_name || 'محلك'} 👋`;
  const kpis = [];
  if (ME.role === 'admin') {
    try {
      const s = await api('/api/reports/summary?period=day');
      const m = await api('/api/reports/summary?period=month');
      kpis.push(['💰 مبيعات اليوم', s.revenue, ' ج.م'], ['🧾 فواتير اليوم', s.invoices, ''],
        ['📈 ربح اليوم', s.profit, ' ج.م'], ['🗓 مبيعات الشهر', m.revenue, ' ج.م']);
      const daily = (await api('/api/reports/daily')).rows.slice(-14);
      const max = Math.max(1, ...daily.map(r => r.revenue));
      $('#dash-chart').innerHTML = daily.length
        ? daily.map(r => `<div class="bar" style="height:${Math.max(4, r.revenue / max * 100)}%" data-tip="${r.day}: ${fmt(r.revenue)} ج.م"></div>`).join('')
        : '<p class="muted">لا مبيعات بعد — أول بيعة هتظهر هنا</p>';
    } catch (e) {}
  } else {
    $('#dash-chart').innerHTML = '<p class="muted">يوم بيع سعيد! ابدأ من نقطة البيع 🛒</p>';
  }
  try {
    const low = (await api('/api/inventory/low-stock')).variants;
    kpis.push(['⚠️ أصناف قربت تخلص', low.length, '']);
    $('#dash-low').innerHTML = low.length
      ? low.slice(0, 6).map(v => `<div class="cart-line"><span>${v.product_name} (${v.size}/${v.color})</span><span class="badge">باقي ${v.quantity}</span></div>`).join('')
      : '<p class="muted">المخزون تمام، مفيش نواقص ✔</p>';
  } catch (e) {}
  $('#dash-kpis').innerHTML = kpis.map(([lbl], i) =>
    `<div class="kpi" style="animation-delay:${i * 70}ms"><div class="num" id="kpi-${i}">0</div><div class="lbl">${lbl}</div></div>`).join('');
  kpis.forEach(([, val, suf], i) => animateNum(document.getElementById('kpi-' + i), val, suf));
  $$('#view-dashboard [data-goto]').forEach(b => b.onclick = () => switchView(b.dataset.goto));
  if (ME.role !== 'admin') $$('#view-dashboard .admin-only').forEach(el => el.classList.add('hidden'));
}
// وضع ليلي محفوظ
if (localStorage.getItem('erp-theme') === 'dark') document.body.classList.add('dark');
const themeBtn = document.getElementById('theme-btn');
function syncThemeBtn() { if (themeBtn) themeBtn.textContent = document.body.classList.contains('dark') ? '☀️ الوضع النهاري' : '🌙 الوضع الليلي'; }
syncThemeBtn();
if (themeBtn) themeBtn.onclick = () => {
  document.body.classList.toggle('dark');
  localStorage.setItem('erp-theme', document.body.classList.contains('dark') ? 'dark' : 'light');
  syncThemeBtn();
};
// تنبيهات لطيفة بدل alert في البيع
const _alert = window.alert;
window.alert = (msg) => toast(String(msg), !/خطأ|لا يكفي|فارغة|غير/.test(String(msg)));
