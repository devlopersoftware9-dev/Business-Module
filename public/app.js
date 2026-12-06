/* Business Module - Firebase edition. Single page app, no build step. Desktop + mobile (PWA). */
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, onAuthStateChanged, signOut } from './vendor/firebase.js';
import * as db from './js/db.js';
import { money, today, addDays } from './js/logic.js';
import { billPdf, receiptPdf, ledgerPdf } from './js/pdf.js';
import { ledgerXlsx } from './js/excel.js';
import * as mail from './js/mail.js';

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let settings = { currency: 'Rs.' };
let emulator = false;
const cur = (n) => `${esc(settings.currency || '')} ${money(n)}`;
const badge = (s) => `<span class="badge ${esc(s)}">${esc(s)}</span>`;
const formData = (form) => Object.fromEntries(new FormData(form).entries());

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), err ? 7000 : 3000);
}
function emailResultToast(email, what) {
  if (!email) toast(`${what} saved (email not sent)`);
  else if (email.ok) toast(`${what} saved and emailed`);
  else toast(`${what} saved, but email failed: ${email.error}`, true);
}
function saveBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const savePdf = (doc, filename) => saveBlob(doc.output('blob'), filename);
const safeName = (s) => String(s).replace(/[^\w.-]+/g, '_');

function modal(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener('click', (e) => e.target === bg && bg.remove());
  document.body.appendChild(bg);
  $$('[data-close]', bg).forEach((b) => (b.onclick = () => bg.remove()));
  onMount && onMount(bg, () => bg.remove());
  return bg;
}

// ---------- layout ----------
const NAV = [
  ['dashboard', '🏠', 'Dashboard'],
  ['bills/new', '➕', 'New Bill'],
  ['bills', '🧾', 'Bills'],
  ['receivable', '⏳', 'Receivable'],
  ['payments', '💰', 'Payments'],
  ['vendors', '👥', 'Vendors'],
  ['ledger', '📒', 'Ledger'],
  ['settings', '⚙️', 'Settings'],
];
const BOTTOM = ['dashboard', 'bills/new', 'receivable', 'ledger', 'vendors'];

function currentRoute() {
  const h = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [path, qs] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}

function shell() {
  const route = currentRoute();
  const isActive = (k) => route.path === k || (k === 'bills' && route.path.startsWith('bills/') && route.path !== 'bills/new');
  const name = esc(settings.company_name || 'Business Module');
  return `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand">${name}</div>
        <nav>${NAV.map(([k, ic, l]) => `<a href="#/${k}" class="${isActive(k) ? 'active' : ''}"><span>${ic}</span>${l}</a>`).join('')}</nav>
        <div class="foot"><div>${esc(db.auth.currentUser?.email || '')}</div><a href="#" id="logout" style="color:#dfe9f3">Log out</a></div>
      </aside>
      <div style="flex:1;min-width:0">
        <div class="topbar"><button id="menuBtn" aria-label="Menu">☰</button><span>${name}</span></div>
        <main class="main" id="view"><div class="empty">Loading…</div></main>
      </div>
      <nav class="bottomnav">${BOTTOM.map((k) => {
        const [, ic, l] = NAV.find((n) => n[0] === k);
        return `<a href="#/${k}" class="${isActive(k) ? 'active' : ''}"><span class="ic">${ic}</span>${l}</a>`;
      }).join('')}</nav>
    </div>`;
}

// ---------- auth screens ----------
function renderLogin(mode = 'login') {
  const signup = mode === 'signup';
  $('#app').innerHTML = `
    <div class="login card">
      <h1>${signup ? 'Create account' : 'Business Module'}</h1>
      <p class="muted">${signup ? 'The first account created becomes the owner of this system.' : 'Log in with your email and password.'}</p>
      <form id="authForm" class="grid">
        <div><label>Email</label><input name="email" type="email" autocomplete="username" required></div>
        <div><label>Password</label><input name="password" type="password" minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}" required></div>
        <button class="btn primary" style="justify-content:center">${signup ? 'Create account' : 'Log in'}</button>
      </form>
      <div class="row between" style="margin-top:12px">
        <a href="#" id="switchMode">${signup ? 'I already have an account' : 'Create account'}</a>
        ${signup ? '' : '<a href="#" id="forgot">Forgot password?</a>'}
      </div>
    </div>`;
  $('#switchMode').onclick = (e) => {
    e.preventDefault();
    renderLogin(signup ? 'login' : 'signup');
  };
  $('#forgot') && ($('#forgot').onclick = async (e) => {
    e.preventDefault();
    const email = $('#authForm').email.value.trim();
    if (!email) return toast('Type your email first', true);
    try {
      await sendPasswordResetEmail(db.auth, email);
      toast('Password reset email sent');
    } catch (err) {
      toast(err.message, true);
    }
  });
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const { email, password } = formData(e.target);
    try {
      if (signup) await createUserWithEmailAndPassword(db.auth, email.trim(), password);
      else await signInWithEmailAndPassword(db.auth, email.trim(), password);
    } catch (err) {
      const msg = String(err.code || err.message);
      toast(/invalid-credential|wrong-password|user-not-found/.test(msg) ? 'Wrong email or password' : /email-already-in-use/.test(msg) ? 'This email already has an account. Log in instead.' : err.message, true);
    }
  };
}

function renderMessage(title, html) {
  $('#app').innerHTML = `<div class="login card"><h1>${title}</h1>${html}</div>`;
  $('#logout2') && ($('#logout2').onclick = () => signOut(db.auth));
}

// ---------- pages ----------
const pages = {};

pages.dashboard = async (v) => {
  const d = await db.dashboard();
  const miniList = (items) =>
    items.length ? `<table><tbody>${items.map(([href, a, b]) => `<tr class="click" data-href="${href}"><td>${esc(a)}</td><td class="num">${b}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">Nothing yet</div>';
  v.innerHTML = `
    <h1>Dashboard</h1>
    <div class="grid stats">
      <div class="stat primary"><div class="label">Total receivable</div><div class="value">${cur(d.total_receivable)}</div></div>
      <div class="stat"><div class="label">Open bills</div><div class="value">${d.open_bills}</div></div>
      <div class="stat"><div class="label">Overdue</div><div class="value" style="color:var(--bad)">${cur(d.overdue.amount)}</div><div class="muted">${d.overdue.count} bill(s)</div></div>
      <div class="stat"><div class="label">Billed this month</div><div class="value">${cur(d.month.billed)}</div></div>
      <div class="stat"><div class="label">Received this month</div><div class="value" style="color:var(--ok)">${cur(d.month.received)}</div></div>
    </div>
    <div class="card">
      <div class="row between"><h2>Receivable by vendor</h2><a class="btn small" href="#/receivable">Receivable bills</a></div>
      ${d.vendors.length ? `<div class="table-wrap"><table class="responsive">
        <thead><tr><th>Vendor</th><th class="num">Billed</th><th class="num">Received</th><th class="num">Receivable</th><th class="num">Open bills</th><th></th></tr></thead>
        <tbody>${d.vendors.map((x) => `<tr>
          <td data-l="Vendor"><b>${esc(x.name)}</b></td>
          <td data-l="Billed" class="num">${money(x.billed)}</td>
          <td data-l="Received" class="num">${money(x.received)}</td>
          <td data-l="Receivable" class="num"><b>${money(x.receivable)}</b></td>
          <td data-l="Open bills" class="num">${x.open_bills}</td>
          <td><a class="btn small" href="#/ledger?vendor=${x.id}">Ledger</a></td></tr>`).join('')}</tbody>
        <tfoot><tr><td data-l="">Total</td><td data-l="Billed" class="num">${money(d.total_billed)}</td><td data-l="Received" class="num">${money(d.total_received)}</td><td data-l="Receivable" class="num">${money(d.total_receivable)}</td><td></td><td></td></tr></tfoot>
      </table></div>` : '<div class="empty">No bills yet. <a href="#/bills/new">Create the first bill</a>.</div>'}
    </div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
      <div class="card"><h2>Recent bills</h2>${miniList(d.recent_bills.map((b) => [`#/bills/${b.id}`, `${b.bill_no} · ${b.vendor_name}`, `${money(b.total)} ${badge(b.status)}`]))}</div>
      <div class="card"><h2>Recent payments</h2>${miniList(d.recent_payments.map((p) => [`#/bills/${p.bill_id}`, `${p.receipt_no} · ${p.vendor_name}`, money(p.amount)]))}</div>
    </div>`;
};

// ----- new bill -----
pages['bills/new'] = async (v, q) => {
  const [vendors, next] = await Promise.all([db.listVendors(), db.nextNumbersPreview()]);
  const s = next.settings;
  const active = vendors.filter((x) => x.active !== false);
  v.innerHTML = `
    <h1>New Bill</h1>
    <form id="billForm">
      <div class="card form-grid">
        <div><label>Bill No (automatic)</label><input value="${esc(next.bill_no)}" disabled></div>
        <div><label>Bill date</label><input type="date" name="bill_date" value="${today()}" required></div>
        <div><label>Due date</label><input type="date" name="due_date" value="${addDays(today(), s.default_due_days)}"></div>
        <div><label>Vendor</label>
          <div class="row" style="flex-wrap:nowrap"><select name="vendor_id" required>
            <option value="">Select vendor…</option>
            ${active.map((x) => `<option value="${x.id}" ${q.vendor === x.id ? 'selected' : ''}>${esc(x.name)}${x.email ? '' : ' (no email)'}</option>`).join('')}
          </select><button type="button" class="btn" id="addVendor" title="Add vendor">＋</button></div>
        </div>
      </div>
      <div class="card">
        <h2>Items</h2>
        <div class="items" id="items">
          <div class="item head"><div>Item name</div><div>Qty</div><div>Rate</div><div class="right">Amount</div><div></div></div>
        </div>
        <button type="button" class="btn" id="addItem">＋ Add item</button>
        <div class="row" style="margin-top:16px;align-items:flex-start">
          <div style="flex:1;min-width:220px"><label>Notes (optional)</label><textarea name="notes"></textarea></div>
          <div class="totals" style="min-width:260px">
            <div><span>Subtotal</span><span id="tSub">0.00</span></div>
            <div><span>Discount</span><input name="discount" type="number" step="0.01" min="0" value="0" style="width:110px;text-align:right"></div>
            <div><span>Tax %</span><input name="tax_percent" type="number" step="0.01" min="0" value="${Number(s.default_tax_percent) || 0}" style="width:110px;text-align:right"></div>
            <div><span>Tax</span><span id="tTax">0.00</span></div>
            <div class="grand"><span>Total</span><span id="tTotal">0.00</span></div>
          </div>
        </div>
      </div>
      <div class="card row">
        <label class="check"><input type="checkbox" name="send_email" ${s.auto_email_bill ? 'checked' : ''}> Email PDF bill to vendor</label>
        <span class="spacer"></span>
        <button class="btn primary" id="saveBill">Save bill</button>
      </div>
    </form>`;

  const items = $('#items');
  const recalc = () => {
    let sub = 0;
    $$('.item:not(.head)', items).forEach((r) => {
      const a = (Number($('.i-qty', r).value) || 0) * (Number($('.i-rate', r).value) || 0);
      $('.amt', r).textContent = money(a);
      sub += a;
    });
    const f = $('#billForm');
    const disc = Number(f.discount.value) || 0;
    const tax = ((sub - disc) * (Number(f.tax_percent.value) || 0)) / 100;
    $('#tSub').textContent = money(sub);
    $('#tTax').textContent = money(tax);
    $('#tTotal').textContent = money(sub - disc + tax);
  };
  const addRow = () => {
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = `
      <div class="name"><input placeholder="Item name" class="i-name" required></div>
      <div><input type="number" placeholder="Qty" class="i-qty" step="any" min="0" value="1" required></div>
      <div><input type="number" placeholder="Rate" class="i-rate" step="any" min="0" required></div>
      <div class="amt">0.00</div>
      <div><button type="button" class="btn small danger i-del" title="Remove">✕</button></div>`;
    items.appendChild(row);
    $('.i-del', row).onclick = () => {
      if ($$('.item:not(.head)', items).length > 1) row.remove();
      recalc();
    };
    $('.i-name', row).focus();
  };
  addRow();
  $('#addItem').onclick = addRow;
  $('#billForm').addEventListener('input', recalc);
  $('#addVendor').onclick = () =>
    vendorModal(null, (nv) => {
      const sel = $('#billForm').vendor_id;
      sel.insertAdjacentHTML('beforeend', `<option value="${nv.id}">${esc(nv.name)}</option>`);
      sel.value = nv.id;
    });

  $('#billForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const send = f.send_email.checked;
    const btn = $('#saveBill');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const bill = await db.createBill({
        bill_date: f.bill_date.value, due_date: f.due_date.value, vendor_id: f.vendor_id.value, notes: f.notes.value,
        discount: f.discount.value, tax_percent: f.tax_percent.value,
        items: $$('.item:not(.head)', items).map((r) => ({ item_name: $('.i-name', r).value, qty: $('.i-qty', r).value, rate: $('.i-rate', r).value })),
      });
      const email = send ? await mail.sendBillEmail(bill.id) : null;
      emailResultToast(email, `Bill ${bill.bill_no}`);
      location.hash = `#/bills/${bill.id}`;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      btn.textContent = 'Save bill';
    }
  };
};

// ----- bill lists -----
function billTable(bills) {
  if (!bills.length) return '<div class="empty">No bills found.</div>';
  const t = bills.reduce((a, b) => ({ total: a.total + b.total, paid: a.paid + b.paid, balance: a.balance + b.balance }), { total: 0, paid: 0, balance: 0 });
  const overdue = (b) => b.status !== 'paid' && b.due_date && b.due_date < today();
  return `<div class="table-wrap"><table class="responsive">
    <thead><tr><th>Bill No</th><th>Date</th><th>Due</th><th>Vendor</th><th class="num">Total</th><th class="num">Received</th><th class="num">Balance</th><th>Status</th><th>Email</th></tr></thead>
    <tbody>${bills.map((b) => `<tr class="click" data-href="#/bills/${b.id}">
      <td data-l="Bill No"><b>${esc(b.bill_no)}</b></td>
      <td data-l="Date">${esc(b.bill_date)}</td>
      <td data-l="Due" style="${overdue(b) ? 'color:var(--bad);font-weight:600' : ''}">${esc(b.due_date || '')}</td>
      <td data-l="Vendor">${esc(b.vendor_name)}</td>
      <td data-l="Total" class="num">${money(b.total)}</td>
      <td data-l="Received" class="num">${money(b.paid)}</td>
      <td data-l="Balance" class="num"><b>${money(b.balance)}</b></td>
      <td data-l="Status">${badge(b.status)}</td>
      <td data-l="Email">${badge(b.email_status || 'pending')}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td data-l="">Total</td><td></td><td></td><td></td><td data-l="Total" class="num">${money(t.total)}</td><td data-l="Received" class="num">${money(t.paid)}</td><td data-l="Balance" class="num">${money(t.balance)}</td><td></td><td></td></tr></tfoot>
  </table></div>`;
}

async function vendorFilter(selected) {
  const vendors = await db.listVendors();
  return `<select id="fVendor" style="max-width:240px"><option value="">All vendors</option>${vendors.map((x) => `<option value="${x.id}" ${selected === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
}

pages.bills = async (v, q) => {
  const status = q.status || '';
  const [bills, vf] = await Promise.all([db.listBills({ status, vendor_id: q.vendor, q: q.q }), vendorFilter(q.vendor)]);
  const tab = (s, l) => `<a href="#/bills?status=${s}${q.vendor ? '&vendor=' + q.vendor : ''}" class="${status === s ? 'active' : ''}">${l}</a>`;
  v.innerHTML = `
    <div class="row between"><h1>Bills</h1><a class="btn primary" href="#/bills/new">＋ New bill</a></div>
    <div class="tabs">${tab('', 'All')}${tab('unpaid', 'Unpaid')}${tab('partial', 'Partial')}${tab('paid', 'Paid')}</div>
    <div class="card">
      <div class="row" style="margin-bottom:10px">${vf}<input id="fSearch" placeholder="Search bill no / vendor" value="${esc(q.q || '')}" style="max-width:240px"></div>
      ${billTable(bills)}
    </div>`;
  const apply = () => {
    const p = new URLSearchParams(Object.entries({ status, vendor: $('#fVendor').value, q: $('#fSearch').value }).filter(([, x]) => x));
    location.hash = '#/bills?' + p;
  };
  $('#fVendor').onchange = apply;
  $('#fSearch').onchange = apply;
};

pages.receivable = async (v, q) => {
  const [bills, vf] = await Promise.all([db.listBills({ status: 'receivable', vendor_id: q.vendor }), vendorFilter(q.vendor)]);
  v.innerHTML = `
    <h1>Receivable</h1>
    <p class="muted">Bills that are not fully paid yet. Open a bill to receive a payment.</p>
    <div class="card"><div class="row" style="margin-bottom:10px">${vf}</div>${billTable(bills)}</div>`;
  $('#fVendor').onchange = (e) => (location.hash = '#/receivable' + (e.target.value ? '?vendor=' + e.target.value : ''));
};

// ----- bill detail -----
pages.bill = async (v, q, billId) => {
  const b = await db.getBill(billId);
  v.innerHTML = `
    <div class="row between">
      <h1>Bill ${esc(b.bill_no)} ${badge(b.status)}</h1>
      <div class="row">
        ${b.balance > 0 ? '<button class="btn primary" id="receive">💰 Receive payment</button>' : ''}
        <button class="btn" id="pdf">📄 PDF</button>
        <button class="btn" id="email">✉️ ${b.email_status === 'sent' ? 'Re-send email' : 'Send email'}</button>
        ${b.payments.length ? '' : '<button class="btn danger" id="del">Delete</button>'}
      </div>
    </div>
    <div class="grid stats">
      <div class="stat"><div class="label">Vendor</div><div class="value" style="font-size:1.05rem"><a href="#/ledger?vendor=${b.vendor_id}">${esc(b.vendor_name)}</a></div><div class="muted">${esc(b.vendor_email || 'no email')}</div></div>
      <div class="stat"><div class="label">Date / Due</div><div class="value" style="font-size:1.05rem">${esc(b.bill_date)}</div><div class="muted">Due ${esc(b.due_date || '-')}</div></div>
      <div class="stat"><div class="label">Total</div><div class="value">${cur(b.total)}</div></div>
      <div class="stat"><div class="label">Received</div><div class="value" style="color:var(--ok)">${cur(b.paid)}</div></div>
      <div class="stat primary"><div class="label">Balance</div><div class="value">${cur(b.balance)}</div></div>
    </div>
    ${b.email_status === 'failed' ? `<div class="card" style="border-color:var(--bad);color:var(--bad)">Email not sent: ${esc(b.email_error)}</div>` : ''}
    <div class="card"><h2>Items</h2><div class="table-wrap"><table class="responsive">
      <thead><tr><th>#</th><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${b.items.map((it, i) => `<tr><td data-l="#">${i + 1}</td><td data-l="Item">${esc(it.item_name)}</td><td data-l="Qty" class="num">${it.qty}</td><td data-l="Rate" class="num">${money(it.rate)}</td><td data-l="Amount" class="num">${money(it.amount)}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="totals" style="margin-top:10px">
      <div><span>Subtotal</span><span>${money(b.subtotal)}</span></div>
      ${b.discount ? `<div><span>Discount</span><span>-${money(b.discount)}</span></div>` : ''}
      ${b.tax_percent ? `<div><span>Tax (${b.tax_percent}%)</span><span>${money(b.tax_amount)}</span></div>` : ''}
      <div class="grand"><span>Total</span><span>${cur(b.total)}</span></div>
    </div>
    ${b.notes ? `<p class="muted">${esc(b.notes)}</p>` : ''}</div>
    <div class="card"><h2>Payments received</h2>${b.payments.length ? `<div class="table-wrap"><table class="responsive">
      <thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th class="num">Amount</th><th>Email</th><th></th></tr></thead>
      <tbody>${b.payments.map((p) => `<tr>
        <td data-l="Receipt">${esc(p.receipt_no)}</td><td data-l="Date">${esc(p.payment_date)}</td><td data-l="Method">${esc(p.method)}</td>
        <td data-l="Reference">${esc(p.reference)}</td><td data-l="Amount" class="num">${money(p.amount)}</td>
        <td data-l="Email">${badge(p.email_status || 'pending')}</td>
        <td><div class="row"><button class="btn small" data-ppdf="${p.id}">PDF</button>
          <button class="btn small" data-pemail="${p.id}">Email</button>
          <button class="btn small danger" data-pdel="${p.id}">Delete</button></div></td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="muted">No payment received yet.</div>'}</div>`;

  $('#receive') && ($('#receive').onclick = () => paymentModal(b));
  $('#pdf').onclick = () => savePdf(billPdf(b, settings), `${b.bill_no}.pdf`);
  $('#email').onclick = async (e) => {
    e.target.disabled = true;
    const r = await mail.sendBillEmail(b.id).catch((err) => ({ ok: false, error: err.message }));
    r.ok ? toast('Email sent') : toast('Email failed: ' + r.error, true);
    render();
  };
  $('#del') &&
    ($('#del').onclick = async () => {
      if (!confirm(`Delete bill ${b.bill_no}?`)) return;
      try {
        await db.deleteBill(b.id);
        toast('Bill deleted');
        location.hash = '#/bills';
      } catch (err) {
        toast(err.message, true);
      }
    });
  $$('[data-ppdf]').forEach((btn) => (btn.onclick = () => {
    const p = b.payments.find((x) => x.id === btn.dataset.ppdf);
    savePdf(receiptPdf(p, b, settings), `${p.receipt_no}.pdf`);
  }));
  $$('[data-pemail]').forEach((btn) => (btn.onclick = async () => {
    btn.disabled = true;
    const r = await mail.sendPaymentEmail(btn.dataset.pemail, b.id).catch((e) => ({ ok: false, error: e.message }));
    r.ok ? toast('Email sent') : toast('Email failed: ' + r.error, true);
    render();
  }));
  $$('[data-pdel]').forEach((btn) => (btn.onclick = async () => {
    if (!confirm('Delete this payment? The bill balance will go back up.')) return;
    try {
      await db.deletePayment(btn.dataset.pdel);
      toast('Payment deleted');
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }));
};

function paymentModal(b) {
  modal(
    `<h2>Receive payment · ${esc(b.bill_no)}</h2>
    <p class="muted">${esc(b.vendor_name)} · Balance ${cur(b.balance)}</p>
    <form id="payForm" class="grid">
      <div class="form-grid">
        <div><label>Payment date</label><input type="date" name="payment_date" value="${today()}" required></div>
        <div><label>Amount</label><input type="number" name="amount" step="0.01" min="0.01" max="${b.balance}" value="${b.balance}" required></div>
        <div><label>Method</label><select name="method"><option>Cash</option><option>Bank Transfer</option><option>Cheque</option><option>Online</option><option>Other</option></select></div>
        <div><label>Reference / Cheque no</label><input name="reference"></div>
      </div>
      <div><label>Notes</label><input name="notes"></div>
      <label class="check"><input type="checkbox" name="send_email" ${settings.auto_email_payment ? 'checked' : ''}> Email vendor and me (reply in the same bill email thread)</label>
      <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save payment</button></div>
    </form>`,
    (root, close) => {
      $('#payForm', root).onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target;
        const send = f.send_email.checked;
        const btn = $('button.primary', f);
        btn.disabled = true;
        try {
          const p = await db.createPayment({ ...formData(f), bill_id: b.id });
          const email = send ? await mail.sendPaymentEmail(p.id, b.id) : null;
          close();
          emailResultToast(email, `Payment ${p.receipt_no}`);
          render();
        } catch (err) {
          toast(err.message, true);
          btn.disabled = false;
        }
      };
    }
  );
}

// ----- payments list -----
pages.payments = async (v, q) => {
  const [rows, vf] = await Promise.all([db.listPayments({ vendor_id: q.vendor, from: q.from, to: q.to }), vendorFilter(q.vendor)]);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  v.innerHTML = `
    <h1>Payments received</h1>
    <div class="card">
      <div class="row" style="margin-bottom:10px">${vf}
        <input type="date" id="fFrom" value="${esc(q.from || '')}" style="max-width:160px"><input type="date" id="fTo" value="${esc(q.to || '')}" style="max-width:160px"></div>
      ${rows.length ? `<div class="table-wrap"><table class="responsive">
        <thead><tr><th>Receipt</th><th>Date</th><th>Vendor</th><th>Bill</th><th>Method</th><th class="num">Amount</th><th>Email</th></tr></thead>
        <tbody>${rows.map((p) => `<tr class="click" data-href="#/bills/${p.bill_id}">
          <td data-l="Receipt">${esc(p.receipt_no)}</td><td data-l="Date">${esc(p.payment_date)}</td><td data-l="Vendor">${esc(p.vendor_name)}</td>
          <td data-l="Bill">${esc(p.bill_no)}</td><td data-l="Method">${esc(p.method)}</td><td data-l="Amount" class="num">${money(p.amount)}</td><td data-l="Email">${badge(p.email_status || 'pending')}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td data-l="">Total</td><td></td><td></td><td></td><td></td><td data-l="Amount" class="num">${money(total)}</td><td></td></tr></tfoot>
      </table></div>` : '<div class="empty">No payments found.</div>'}
    </div>`;
  const apply = () => {
    const p = new URLSearchParams(Object.entries({ vendor: $('#fVendor').value, from: $('#fFrom').value, to: $('#fTo').value }).filter(([, x]) => x));
    location.hash = '#/payments?' + p;
  };
  ['#fVendor', '#fFrom', '#fTo'].forEach((s) => ($(s).onchange = apply));
};

// ----- vendors -----
function vendorModal(vendor, onSaved) {
  const x = vendor || { active: true };
  modal(
    `<h2>${vendor ? 'Edit vendor' : 'Add vendor'}</h2>
    <form id="vForm" class="grid">
      <div><label>Name *</label><input name="name" value="${esc(x.name)}" required></div>
      <div class="form-grid">
        <div><label>Email (bills are sent here)</label><input type="email" name="email" value="${esc(x.email)}"></div>
        <div><label>Phone</label><input name="phone" value="${esc(x.phone)}"></div>
      </div>
      <div><label>Address</label><textarea name="address">${esc(x.address)}</textarea></div>
      <div class="form-grid">
        <div><label>Opening balance (receivable)</label><input type="number" step="0.01" name="opening_balance" value="${x.opening_balance || 0}"></div>
        <div><label>Opening date</label><input type="date" name="opening_date" value="${esc(x.opening_date || '')}"></div>
      </div>
      <label class="check"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''}> Active</label>
      <div class="row">${vendor ? '<button type="button" class="btn danger" id="vDel">Delete</button>' : ''}<span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>
    </form>`,
    (root, close) => {
      $('#vForm', root).onsubmit = async (e) => {
        e.preventDefault();
        try {
          const saved = await db.saveVendor({ ...formData(e.target), active: e.target.active.checked }, vendor?.id);
          close();
          toast('Vendor saved');
          onSaved ? onSaved(saved) : render();
        } catch (err) {
          toast(err.message, true);
        }
      };
      $('#vDel', root) && ($('#vDel', root).onclick = async () => {
        if (!confirm(`Delete vendor ${vendor.name}?`)) return;
        try {
          await db.deleteVendor(vendor.id);
          close();
          toast('Vendor deleted');
          render();
        } catch (err) {
          toast(err.message, true);
        }
      });
    }
  );
}

pages.vendors = async (v) => {
  const rows = await db.listVendors();
  v.innerHTML = `
    <div class="row between"><h1>Vendors</h1><button class="btn primary" id="addV">＋ Add vendor</button></div>
    <div class="card">${rows.length ? `<div class="table-wrap"><table class="responsive">
      <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th class="num">Receivable</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((x) => `<tr>
        <td data-l="Name"><b>${esc(x.name)}</b></td><td data-l="Email">${esc(x.email)}</td><td data-l="Phone">${esc(x.phone)}</td>
        <td data-l="Receivable" class="num">${money(db.vendorBalance(x))}</td><td data-l="Status">${x.active !== false ? 'Active' : 'Inactive'}</td>
        <td><div class="row"><a class="btn small" href="#/ledger?vendor=${x.id}">Ledger</a><a class="btn small" href="#/bills/new?vendor=${x.id}">Bill</a><button class="btn small" data-edit="${x.id}">Edit</button></div></td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty">No vendors yet.</div>'}</div>`;
  $('#addV').onclick = () => vendorModal(null);
  $$('[data-edit]').forEach((b) => (b.onclick = () => vendorModal(rows.find((r) => r.id === b.dataset.edit))));
};

// ----- ledger -----
pages.ledger = async (v, q) => {
  const vendors = await db.listVendors();
  const vid = q.vendor || '';
  v.innerHTML = `
    <h1>Vendor Ledger</h1>
    <div class="card row">
      <select id="lVendor" style="max-width:260px"><option value="">Select vendor…</option>${vendors.map((x) => `<option value="${x.id}" ${vid === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <label style="margin:0">From</label><input type="date" id="lFrom" value="${esc(q.from || '')}" style="max-width:160px">
      <label style="margin:0">To</label><input type="date" id="lTo" value="${esc(q.to || '')}" style="max-width:160px">
    </div>
    <div id="ledgerOut">${vid ? '<div class="empty">Loading…</div>' : '<div class="empty">Select a vendor to see the ledger.</div>'}</div>`;
  const apply = () => {
    const p = new URLSearchParams(Object.entries({ vendor: $('#lVendor').value, from: $('#lFrom').value, to: $('#lTo').value }).filter(([, x]) => x));
    location.hash = '#/ledger?' + p;
  };
  ['#lVendor', '#lFrom', '#lTo'].forEach((s) => ($(s).onchange = apply));
  if (!vid) return;
  const l = await db.vendorLedger(vid, { from: q.from, to: q.to });
  $('#ledgerOut').innerHTML = `
    <div class="card">
      <div class="row between">
        <div><h2 style="margin:0">${esc(l.vendor.name)}</h2><div class="muted">${esc([l.vendor.email, l.vendor.phone].filter(Boolean).join(' · '))}</div></div>
        <div class="row"><button class="btn" id="xlsx">⬇ Excel</button><button class="btn" id="lpdf">⬇ PDF</button></div>
      </div>
      <div class="grid stats" style="margin-top:12px">
        <div class="stat"><div class="label">Debit (billed)</div><div class="value">${cur(l.totals.debit)}</div></div>
        <div class="stat"><div class="label">Credit (received)</div><div class="value" style="color:var(--ok)">${cur(l.totals.credit)}</div></div>
        <div class="stat primary"><div class="label">Receivable</div><div class="value">${cur(l.closing_balance)}</div></div>
      </div>
      ${l.rows.length ? `<div class="table-wrap"><table class="responsive">
        <thead><tr><th>Date</th><th>Ref</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
        <tbody>${l.rows.map((r) => `<tr class="${r.ref_id ? 'click' : ''}" ${r.ref_id ? `data-href="#/bills/${r.ref_id}"` : ''}>
          <td data-l="Date">${esc(r.date)}</td><td data-l="Ref">${esc(r.ref)}</td><td data-l="Description">${esc(r.description)}</td>
          <td data-l="Debit" class="num">${r.debit ? money(r.debit) : ''}</td><td data-l="Credit" class="num">${r.credit ? money(r.credit) : ''}</td>
          <td data-l="Balance" class="num"><b>${money(r.balance)}</b></td></tr>`).join('')}</tbody>
        <tfoot><tr><td data-l="">Total</td><td></td><td></td><td data-l="Debit" class="num">${money(l.totals.debit)}</td><td data-l="Credit" class="num">${money(l.totals.credit)}</td><td data-l="Balance" class="num">${money(l.closing_balance)}</td></tr></tfoot>
      </table></div>` : '<div class="empty">No entries in this period.</div>'}
    </div>`;
  $('#lpdf').onclick = () => savePdf(ledgerPdf(l, settings), `Ledger_${safeName(l.vendor.name)}.pdf`);
  $('#xlsx').onclick = async (e) => {
    e.target.disabled = true;
    try {
      saveBlob(await ledgerXlsx(l, settings), `Ledger_${safeName(l.vendor.name)}.xlsx`);
    } catch (err) {
      toast(err.message, true);
    }
    e.target.disabled = false;
  };
};

// ----- settings -----
pages.settings = async (v) => {
  const [s, counters, members, log] = await Promise.all([db.getSettings(), db.getCounters(), db.getMembers(), db.listEmailLog()]);
  const inp = (k, label, type = 'text', extra = '') => `<div><label>${label}</label><input name="${k}" type="${type}" value="${esc(s[k])}" ${extra}></div>`;
  const chk = (k, label) => `<label class="check"><input type="checkbox" data-bool="${k}" ${s[k] ? 'checked' : ''}> ${label}</label>`;
  v.innerHTML = `
    <h1>Settings</h1>
    <form id="setForm">
      <div class="card"><h2>Company</h2><div class="form-grid">
        ${inp('company_name', 'Company name')}${inp('company_email', 'Company email (copies of emails come here)', 'email')}${inp('company_phone', 'Phone')}${inp('currency', 'Currency symbol')}
      </div>
      <div style="margin-top:12px"><label>Address</label><textarea name="company_address">${esc(s.company_address)}</textarea></div>
      <div style="margin-top:12px"><label>Logo (PNG/JPG, shown on PDFs, max 300 KB)</label><input type="file" id="logoFile" accept="image/png,image/jpeg">
        <input type="hidden" name="company_logo" value="${esc(s.company_logo)}">
        <div class="row"><img class="logo-preview ${s.company_logo ? '' : 'hidden'}" id="logoPrev" src="${esc(s.company_logo)}">${s.company_logo ? '<button type="button" class="btn small" id="logoDel">Remove logo</button>' : ''}</div></div>
      </div>
      <div class="card"><h2>Bill &amp; receipt numbering</h2><div class="form-grid">
        ${inp('bill_prefix', 'Bill prefix')}<div><label>Next bill number</label><input name="c_bill" type="number" min="1" value="${counters.bill}"></div>
        ${inp('receipt_prefix', 'Receipt prefix')}<div><label>Next receipt number</label><input name="c_receipt" type="number" min="1" value="${counters.receipt}"></div>
        ${inp('number_padding', 'Number digits (5 → 00001)', 'number', 'min="0" max="10"')}
        ${inp('default_tax_percent', 'Default tax %', 'number', 'step="0.01"')}${inp('default_due_days', 'Default due days', 'number', 'min="0"')}
      </div><div style="margin-top:12px"><label>Bill footer text</label><input name="bill_footer" value="${esc(s.bill_footer)}"></div></div>
      <div class="card"><h2>Email</h2>
        <p class="muted">Emails go from your Gmail through your free email sender (Google Apps Script, see the <code>mailer</code> folder / README). Sending is automatic, no popups.</p>
        <div class="form-grid">
          ${inp('mailer_url', 'Email sender URL (…/exec)', 'url')}${inp('mailer_key', 'Email sender key', 'password', 'autocomplete="new-password"')}
          ${inp('mailer_email', 'Sending Gmail address (filled by Test)', 'email')}
        </div>
        <div class="row" style="margin-top:10px"><button type="button" class="btn" id="testMail">Test email sender</button><span class="muted" id="testOut"></span></div>
        <div class="grid" style="margin-top:12px">
          ${chk('auto_email_bill', 'Tick "email bill to vendor" by default on new bills')}
          ${chk('auto_email_payment', 'Tick "email vendor and me" by default when receiving a payment')}
          ${chk('cc_self', 'CC the company email on bill emails')}
        </div>
      </div>
      <div class="card"><h2>Email templates</h2>
        <p class="muted">Placeholders: {company_name} {vendor_name} {bill_no} {bill_date} {due_date} {total} {currency}. Payment email also: {receipt_no} {payment_date} {amount} {paid} {balance} {method}. Payment emails reuse the bill subject with "Re:" so they stay in the same thread.</p>
        <div class="grid">
          ${inp('bill_email_subject', 'Bill email subject')}
          <div><label>Bill email body</label><textarea name="bill_email_body" rows="6">${esc(s.bill_email_body)}</textarea></div>
          <div><label>Payment email body</label><textarea name="payment_email_body" rows="6">${esc(s.payment_email_body)}</textarea></div>
        </div>
      </div>
      <div class="card row"><span class="spacer"></span><button class="btn primary">Save settings</button></div>
    </form>
    <div class="card"><h2>Users who can use this system</h2>
      <p class="muted">Google email addresses, one per line. They create an account with this email on the login page.</p>
      <form id="memForm" class="grid"><textarea name="emails" rows="4">${esc(members.join('\n'))}</textarea><div><button class="btn">Save users</button></div></form>
    </div>
    <div class="card"><h2>Email log</h2>${log.length ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Time</th><th>Type</th><th>Ref</th><th>To</th><th>Status</th></tr></thead><tbody>${log
      .map((l) => `<tr><td data-l="Time">${esc(new Date(l.created).toLocaleString())}</td><td data-l="Type">${esc(l.kind)}</td><td data-l="Ref">${esc(l.ref)}</td><td data-l="To">${esc(l.to)}</td><td data-l="Status">${badge(l.status)}${l.error ? ' ' + esc(l.error) : ''}</td></tr>`)
      .join('')}</tbody></table></div>` : '<div class="muted">No emails yet.</div>'}</div>`;

  const f = $('#setForm');
  $('#logoFile').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 300 * 1024) return toast('Logo must be under 300 KB', true);
    const rd = new FileReader();
    rd.onload = () => {
      f.company_logo.value = rd.result;
      $('#logoPrev').src = rd.result;
      $('#logoPrev').classList.remove('hidden');
    };
    rd.readAsDataURL(file);
  };
  $('#logoDel') && ($('#logoDel').onclick = () => {
    f.company_logo.value = '';
    $('#logoPrev').classList.add('hidden');
  });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = formData(f);
    $$('[data-bool]', f).forEach((c) => (body[c.dataset.bool] = c.checked));
    for (const k of ['number_padding', 'default_tax_percent', 'default_due_days']) body[k] = Number(body[k]) || 0;
    try {
      await db.saveSettings(body);
      await db.setCounters({ bill: body.c_bill, receipt: body.c_receipt });
      settings = await db.getSettings();
      toast('Settings saved');
      render();
    } catch (err) {
      toast(err.message, true);
    }
  };
  $('#testMail').onclick = async () => {
    $('#testOut').textContent = 'Testing…';
    try {
      const r = await mail.testMailer({ mailer_url: f.mailer_url.value.trim(), mailer_key: f.mailer_key.value.trim() });
      f.mailer_email.value = r.email || '';
      $('#testOut').textContent = `Working. Emails will go from ${r.email}. Press Save settings.`;
    } catch (err) {
      $('#testOut').textContent = err.message;
    }
  };
  $('#memForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await db.setMembers(e.target.emails.value.split(/[\s,]+/));
      toast('Users saved');
    } catch (err) {
      toast('Could not save users (you cannot remove yourself): ' + err.message, true);
    }
  };
};

// ---------- router ----------
async function render() {
  const user = db.auth.currentUser;
  if (!user) return renderLogin();
  try {
    settings = await db.getSettings();
  } catch (e) {
    return renderMessage('Error', `<p>${esc(e.message)}</p>`);
  }
  $('#app').innerHTML = shell();
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  $('#logout').onclick = async (e) => {
    e.preventDefault();
    sessionStorage.clear();
    await signOut(db.auth);
  };
  const view = $('#view');
  view.onclick = (e) => {
    const tr = e.target.closest('[data-href]');
    if (tr && !e.target.closest('a,button')) location.hash = tr.dataset.href;
  };
  const { path, query } = currentRoute();
  try {
    const m = /^bills\/([\w-]+)$/.exec(path);
    if (path === 'bills/new') await pages['bills/new'](view, query);
    else if (m) await pages.bill(view, query, m[1]);
    else if (pages[path]) await pages[path](view, query);
    else location.hash = '#/dashboard';
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="card" style="color:var(--bad)">${esc(err.message)}</div>`;
  }
  window.scrollTo(0, 0);
}

async function start() {
  try {
    ({ emulator } = await db.initFirebase());
  } catch (e) {
    if (e.message === 'FIREBASE_NOT_CONFIGURED')
      return renderMessage('Setup needed', '<p>Firebase is not configured yet. Deploy this app to Firebase Hosting, or fill <code>js/firebase-config.js</code>. See README.</p>');
    return renderMessage('Error', `<p>${esc(e.message)}</p>`);
  }
  let started = false;
  onAuthStateChanged(db.auth, async (user) => {
    if (!user) return renderLogin();
    try {
      const access = await db.ensureAccess(user.email);
      if (access === 'denied')
        return renderMessage('No access', `<p>${esc(user.email)} is not allowed to use this system. Ask the owner to add this email in Settings → Users, then log in again.</p><button class="btn" id="logout2">Log out</button>`);
      if (access === 'claimed') toast('Welcome! You are the owner of this system. Fill in Settings first.');
    } catch (e) {
      return renderMessage('Error', `<p>${esc(e.message)}</p><button class="btn" id="logout2">Log out</button>`);
    }
    if (!started) {
      started = true;
      window.addEventListener('hashchange', render);
    }
    render();
  });
}

start();
if ('serviceWorker' in navigator && !db.isLocal) navigator.serviceWorker.register('/sw.js').catch(() => {});
