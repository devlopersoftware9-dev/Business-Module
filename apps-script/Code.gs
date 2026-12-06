/**
 * Business Module - vendor bills, receivables, payments, ledger.
 * Database = this Google Sheet. Emails = your Gmail. 100% free, no server.
 *
 * Setup (one time): Extensions > Apps Script, paste Code.gs and Index.html,
 * Services (+) > Gmail API > Add, then Deploy > New deployment > Web app
 * (Execute as: Me, Who has access: Only myself) and open the link.
 */

// ===================== web app =====================
function doGet() {
  setupSheets_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(getSettings_().company_name || 'Business Module')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // lets the installable phone app (docs/ folder) show it
}

/** Single entry point for the page: google.script.run.api(action, payloadJson) */
function api(action, payloadJson) {
  try {
    const p = payloadJson ? JSON.parse(payloadJson) : {};
    const fn = API_[action];
    if (!fn) throw new Error('Unknown action ' + action);
    return JSON.stringify({ ok: true, data: fn(p) });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e) });
  }
}

const API_ = {
  bootstrap: () => ({ settings: publicSettings_(), user: myEmail_() }),
  dashboard: () => dashboard_(),
  listVendors: () => listVendors_(),
  saveVendor: (p) => saveVendor_(p, p.id),
  deleteVendor: (p) => deleteVendor_(p.id),
  nextBillNo: () => ({ bill_no: formatNumber_(getSettings_().bill_prefix, Number(getSettings_().next_bill_number) || 1, getSettings_().number_padding), settings: publicSettings_() }),
  createBill: (p) => {
    const bill = createBill_(p);
    const email = p.send_email ? sendBillEmail_(bill.id) : null;
    return { bill: getBill_(bill.id), email: email };
  },
  getBill: (p) => getBill_(p.id),
  listBills: (p) => listBills_(p),
  deleteBill: (p) => deleteBill_(p.id),
  sendBillEmail: (p) => sendBillEmail_(p.id),
  createPayment: (p) => {
    const pay = createPayment_(p);
    const email = p.send_email ? sendPaymentEmail_(pay.id) : null;
    return { payment: pay, email: email };
  },
  listPayments: (p) => listPayments_(p),
  deletePayment: (p) => deletePayment_(p.id),
  sendPaymentEmail: (p) => sendPaymentEmail_(p.id),
  ledger: (p) => vendorLedger_(p.vendor_id, p),
  billPdf: (p) => { const b = getBill_(p.id); return { filename: b.bill_no + '.pdf', base64: Utilities.base64Encode(billPdfBlob_(b).getBytes()) }; },
  receiptPdf: (p) => { const pay = getPayment_(p.id); return { filename: pay.receipt_no + '.pdf', base64: Utilities.base64Encode(receiptPdfBlob_(pay, getBill_(pay.bill_id)).getBytes()) }; },
  ledgerPdf: (p) => { const l = vendorLedger_(p.vendor_id, p); return { filename: 'Ledger_' + safeName_(l.vendor.name) + '.pdf', base64: Utilities.base64Encode(ledgerPdfBlob_(l).getBytes()) }; },
  ledgerXlsx: (p) => { const l = vendorLedger_(p.vendor_id, p); return { filename: 'Ledger_' + safeName_(l.vendor.name) + '.xlsx', base64: Utilities.base64Encode(ledgerXlsx_(l)) }; },
  getSettings: () => getSettings_(),
  saveSettings: (p) => { saveSettings_(p); return getSettings_(); },
  emailLog: () => table_('EmailLog').all().reverse().slice(0, 30),
  testEmail: (p) => { checkGmail_(); GmailApp.sendEmail(p.to || myEmail_(), 'Test email from ' + getSettings_().company_name, 'Email is working.'); return { ok: true }; },
};

// ===================== sheet tables =====================
const TABLES_ = {
  Vendors: ['id', 'name', 'email', 'phone', 'address', 'opening_balance', 'opening_date', 'active', 'created'],
  Bills: ['id', 'bill_no', 'bill_date', 'due_date', 'vendor_id', 'vendor_name', 'vendor_email', 'notes', 'subtotal', 'discount', 'tax_percent', 'tax_amount', 'total', 'paid', 'balance', 'status', 'email_status', 'email_error', 'email_subject', 'message_id', 'thread_id', 'created'],
  BillItems: ['bill_id', 'bill_no', 'item_name', 'qty', 'rate', 'amount'],
  Payments: ['id', 'receipt_no', 'bill_id', 'bill_no', 'vendor_id', 'vendor_name', 'payment_date', 'amount', 'method', 'reference', 'notes', 'email_status', 'email_error', 'message_id', 'created'],
  Settings: ['key', 'value'],
  EmailLog: ['time', 'kind', 'ref', 'to', 'cc', 'subject', 'status', 'error'],
};
const TEXT_COLS_ = ['id', 'bill_no', 'receipt_no', 'bill_id', 'vendor_id', 'bill_date', 'due_date', 'payment_date', 'opening_date', 'phone', 'message_id', 'thread_id', 'key', 'value', 'reference', 'time'];

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function setupSheets_() {
  const ss = ss_();
  Object.keys(TABLES_).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      const cols = TABLES_[name];
      sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#1f4e79').setFontColor('#ffffff');
      sh.setFrozenRows(1);
      cols.forEach(function (c, i) {
        if (TEXT_COLS_.indexOf(c) >= 0) sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
      });
    }
  });
  const def = ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
}

function cellOut_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return v;
}

function table_(name) {
  const cols = TABLES_[name];
  const sh = ss_().getSheetByName(name) || (setupSheets_(), ss_().getSheetByName(name));
  function rows() {
    const n = sh.getLastRow() - 1;
    if (n <= 0) return [];
    return sh.getRange(2, 1, n, cols.length).getValues();
  }
  function toObj(r) {
    const o = {};
    cols.forEach(function (c, i) { o[c] = cellOut_(r[i]); });
    return o;
  }
  function toRow(o) {
    return cols.map(function (c) { return o[c] === undefined || o[c] === null ? '' : o[c]; });
  }
  return {
    all: function () { return rows().map(toObj).filter(function (o) { return o[cols[0]] !== ''; }); },
    insert: function (o) { sh.appendRow(toRow(o)); return o; },
    insertMany: function (list) {
      if (!list.length) return;
      sh.getRange(sh.getLastRow() + 1, 1, list.length, cols.length).setValues(list.map(toRow));
    },
    find: function (id) { return this.all().filter(function (o) { return String(o.id) === String(id); })[0] || null; },
    update: function (id, patch) {
      const data = rows();
      for (let i = 0; i < data.length; i++) {
        if (String(data[i][0]) === String(id)) {
          const o = Object.assign(toObj(data[i]), patch);
          sh.getRange(i + 2, 1, 1, cols.length).setValues([toRow(o)]);
          return o;
        }
      }
      throw new Error(name + ' row not found');
    },
    removeWhere: function (pred) {
      const data = rows();
      for (let i = data.length - 1; i >= 0; i--) if (pred(toObj(data[i]))) sh.deleteRow(i + 2);
    },
  };
}

// ===================== settings =====================
const DEFAULT_SETTINGS_ = {
  company_name: 'My Company', company_address: '', company_phone: '', company_email: '', company_logo: '', currency: 'Rs.',
  bill_prefix: 'INV-', next_bill_number: 1, receipt_prefix: 'RCPT-', next_receipt_number: 1, number_padding: 5,
  default_tax_percent: 0, default_due_days: 15, bill_footer: 'Thank you for your business.',
  auto_email_bill: 'yes', auto_email_payment: 'yes', cc_self: 'yes',
  bill_email_subject: 'Bill {bill_no} from {company_name}',
  bill_email_body: 'Dear {vendor_name},\n\nPlease find attached bill {bill_no} dated {bill_date} for {currency} {total}.\n\nRegards,\n{company_name}',
  payment_email_body: 'Dear {vendor_name},\n\nWe have received {currency} {amount} on {payment_date} against bill {bill_no} (receipt {receipt_no}).\nRemaining balance on this bill: {currency} {balance}.\n\nRegards,\n{company_name}',
};

function getSettings_() {
  const s = Object.assign({}, DEFAULT_SETTINGS_);
  table_('Settings').all().forEach(function (r) { s[r.key] = r.value; });
  return s;
}
function publicSettings_() {
  return getSettings_();
}
function saveSettings_(obj) {
  const t = table_('Settings');
  const existing = {};
  t.all().forEach(function (r) { existing[r.key] = true; });
  Object.keys(obj).forEach(function (k) {
    if (!(k in DEFAULT_SETTINGS_)) return;
    const v = obj[k] === null || obj[k] === undefined ? '' : String(obj[k]);
    if (existing[k]) t.update(k, { value: v }); else t.insert({ key: k, value: v });
  });
}
// Settings table uses "key" as its id column
function myEmail_() {
  try { return Session.getEffectiveUser().getEmail(); } catch (e) { return ''; }
}

// ===================== helpers =====================
function r2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function today_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function uid_() { return Utilities.getUuid().slice(0, 8) + Date.now().toString(36); }
function money_(n) {
  const v = r2_(n).toFixed(2).split('.');
  return v[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + v[1];
}
function formatNumber_(prefix, n, pad) {
  let s = String(n);
  while (s.length < (Number(pad) || 0)) s = '0' + s;
  return (prefix || '') + s;
}
function addDays_(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
}
function fill_(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? String(vars[k]) : m; });
}
function esc_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}
function safeName_(s) { return String(s).replace(/[^\w.-]+/g, '_'); }
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function billStatus_(total, paid) {
  if (paid <= 0) return total > 0 ? 'unpaid' : 'paid';
  return paid >= total - 0.001 ? 'paid' : 'partial';
}

function computeBill_(p) {
  const items = p.items || [];
  if (!items.length) throw new Error('Add at least one item');
  const clean = items.map(function (it, i) {
    const name = String(it.item_name || '').trim();
    const qty = Number(it.qty);
    const rate = Number(it.rate);
    if (!name) throw new Error('Item ' + (i + 1) + ': name is required');
    if (!(qty > 0)) throw new Error('Item ' + (i + 1) + ': quantity must be more than 0');
    if (it.rate === '' || it.rate === null || it.rate === undefined || !(rate >= 0)) throw new Error('Item ' + (i + 1) + ': rate is required');
    return { item_name: name, qty: qty, rate: r2_(rate), amount: r2_(qty * rate) };
  });
  const subtotal = r2_(clean.reduce(function (a, it) { return a + it.amount; }, 0));
  const discount = r2_(p.discount);
  const tax_percent = Number(p.tax_percent) || 0;
  const tax_amount = r2_(((subtotal - discount) * tax_percent) / 100);
  const total = r2_(subtotal - discount + tax_amount);
  if (total < 0) throw new Error('Total cannot be negative');
  return { items: clean, subtotal: subtotal, discount: discount, tax_percent: tax_percent, tax_amount: tax_amount, total: total };
}

// ===================== vendors =====================
function listVendors_() {
  const bills = table_('Bills').all();
  const pays = table_('Payments').all();
  return table_('Vendors').all().map(function (v) {
    const billed = r2_(bills.filter(function (b) { return b.vendor_id === v.id; }).reduce(function (a, b) { return a + Number(b.total); }, 0));
    const received = r2_(pays.filter(function (p) { return p.vendor_id === v.id; }).reduce(function (a, p) { return a + Number(p.amount); }, 0));
    return Object.assign(v, { active: v.active !== 'no', opening_balance: Number(v.opening_balance) || 0, billed: billed, received: received, balance: r2_((Number(v.opening_balance) || 0) + billed - received) });
  }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
}
function getVendor_(id) {
  const v = table_('Vendors').find(id);
  if (!v) throw new Error('Vendor not found');
  v.opening_balance = Number(v.opening_balance) || 0;
  return v;
}
function saveVendor_(p, id) {
  const name = String(p.name || '').trim();
  if (!name) throw new Error('Vendor name is required');
  const v = {
    name: name, email: String(p.email || '').trim(), phone: String(p.phone || '').trim(), address: String(p.address || '').trim(),
    opening_balance: r2_(p.opening_balance), opening_date: p.opening_date || '', active: p.active === false ? 'no' : 'yes',
  };
  if (id) return table_('Vendors').update(id, v);
  return table_('Vendors').insert(Object.assign({ id: uid_(), created: new Date().toISOString() }, v));
}
function deleteVendor_(id) {
  if (table_('Bills').all().some(function (b) { return b.vendor_id === id; })) throw new Error('Vendor has bills. Mark it inactive instead.');
  table_('Vendors').removeWhere(function (v) { return v.id === id; });
  return true;
}

// ===================== bills =====================
function normBill_(b) {
  ['subtotal', 'discount', 'tax_percent', 'tax_amount', 'total', 'paid'].forEach(function (k) { b[k] = Number(b[k]) || 0; });
  b.balance = r2_(b.total - b.paid);
  return b;
}
function createBill_(p) {
  const s = getSettings_();
  const vendor = getVendor_(p.vendor_id);
  const calc = computeBill_({ items: p.items, discount: p.discount, tax_percent: p.tax_percent === '' || p.tax_percent === undefined ? s.default_tax_percent : p.tax_percent });
  const bill_date = p.bill_date || today_();
  return withLock_(function () {
    const n = Number(getSettings_().next_bill_number) || 1;
    const bill = {
      id: uid_(), bill_no: formatNumber_(s.bill_prefix, n, s.number_padding), bill_date: bill_date,
      due_date: p.due_date || addDays_(bill_date, s.default_due_days),
      vendor_id: vendor.id, vendor_name: vendor.name, vendor_email: vendor.email, notes: p.notes || '',
      subtotal: calc.subtotal, discount: calc.discount, tax_percent: calc.tax_percent, tax_amount: calc.tax_amount, total: calc.total,
      paid: 0, balance: calc.total, status: billStatus_(calc.total, 0), email_status: 'pending', created: new Date().toISOString(),
    };
    table_('Bills').insert(bill);
    table_('BillItems').insertMany(calc.items.map(function (it) { return Object.assign({ bill_id: bill.id, bill_no: bill.bill_no }, it); }));
    saveSettings_({ next_bill_number: n + 1 });
    return bill;
  });
}
function getBill_(id) {
  const b = table_('Bills').find(id);
  if (!b) throw new Error('Bill not found');
  normBill_(b);
  const v = table_('Vendors').find(b.vendor_id) || {};
  b.vendor_phone = v.phone || '';
  b.vendor_address = v.address || '';
  b.vendor_email = v.email || b.vendor_email;
  b.items = table_('BillItems').all().filter(function (i) { return i.bill_id === id; }).map(function (i) {
    return { item_name: i.item_name, qty: Number(i.qty), rate: Number(i.rate), amount: Number(i.amount) };
  });
  b.payments = table_('Payments').all().filter(function (p) { return p.bill_id === id; }).map(normPay_)
    .sort(function (a, c) { return String(a.payment_date).localeCompare(String(c.payment_date)) || String(a.created).localeCompare(String(c.created)); });
  return b;
}
function listBills_(p) {
  p = p || {};
  let rows = table_('Bills').all().map(normBill_);
  if (p.status === 'receivable') rows = rows.filter(function (b) { return b.status !== 'paid'; });
  else if (p.status) rows = rows.filter(function (b) { return b.status === p.status; });
  if (p.vendor_id) rows = rows.filter(function (b) { return b.vendor_id === p.vendor_id; });
  if (p.q) {
    const q = String(p.q).toLowerCase();
    rows = rows.filter(function (b) { return String(b.bill_no).toLowerCase().indexOf(q) >= 0 || String(b.vendor_name).toLowerCase().indexOf(q) >= 0; });
  }
  return rows.sort(function (a, b) { return String(b.bill_date).localeCompare(String(a.bill_date)) || String(b.created).localeCompare(String(a.created)); });
}
function deleteBill_(id) {
  const b = getBill_(id);
  if (b.payments.length) throw new Error('This bill has payments. Delete the payments first.');
  table_('BillItems').removeWhere(function (i) { return i.bill_id === id; });
  table_('Bills').removeWhere(function (x) { return x.id === id; });
  return true;
}
function refreshBill_(billId) {
  const b = normBill_(table_('Bills').find(billId));
  const paid = r2_(table_('Payments').all().filter(function (p) { return p.bill_id === billId; }).reduce(function (a, p) { return a + Number(p.amount); }, 0));
  table_('Bills').update(billId, { paid: paid, balance: r2_(b.total - paid), status: billStatus_(b.total, paid) });
}

// ===================== payments =====================
function normPay_(p) { p.amount = Number(p.amount) || 0; return p; }
function getPayment_(id) {
  const p = table_('Payments').find(id);
  if (!p) throw new Error('Payment not found');
  return normPay_(p);
}
function createPayment_(p) {
  const amount = r2_(p.amount);
  if (!(amount > 0)) throw new Error('Amount must be more than 0');
  return withLock_(function () {
    const b = getBill_(p.bill_id);
    if (amount > b.balance + 0.001) throw new Error('Amount is more than the bill balance (' + b.balance + ')');
    const s = getSettings_();
    const n = Number(s.next_receipt_number) || 1;
    const pay = {
      id: uid_(), receipt_no: formatNumber_(s.receipt_prefix, n, s.number_padding), bill_id: b.id, bill_no: b.bill_no,
      vendor_id: b.vendor_id, vendor_name: b.vendor_name, payment_date: p.payment_date || today_(), amount: amount,
      method: p.method || 'Cash', reference: p.reference || '', notes: p.notes || '', email_status: 'pending', created: new Date().toISOString(),
    };
    table_('Payments').insert(pay);
    saveSettings_({ next_receipt_number: n + 1 });
    refreshBill_(b.id);
    return pay;
  });
}
function deletePayment_(id) {
  const p = getPayment_(id);
  withLock_(function () {
    table_('Payments').removeWhere(function (x) { return x.id === id; });
    refreshBill_(p.bill_id);
  });
  return true;
}
function listPayments_(p) {
  p = p || {};
  return table_('Payments').all().map(normPay_).filter(function (x) {
    return (!p.vendor_id || x.vendor_id === p.vendor_id) && (!p.from || x.payment_date >= p.from) && (!p.to || x.payment_date <= p.to);
  }).sort(function (a, b) { return String(b.payment_date).localeCompare(String(a.payment_date)) || String(b.created).localeCompare(String(a.created)); });
}

// ===================== ledger & dashboard =====================
function vendorLedger_(vendorId, range) {
  range = range || {};
  const vendor = getVendor_(vendorId);
  const entries = [];
  const ob = r2_(vendor.opening_balance);
  if (ob) entries.push({ date: vendor.opening_date || '', type: 'opening', ref: '', description: 'Opening balance', debit: ob > 0 ? ob : 0, credit: ob < 0 ? -ob : 0, sort: 0, created: '' });
  table_('Bills').all().filter(function (b) { return b.vendor_id === vendorId; }).forEach(function (b) {
    entries.push({ date: b.bill_date, type: 'bill', ref: b.bill_no, ref_id: b.id, description: 'Bill ' + b.bill_no, debit: r2_(b.total), credit: 0, sort: 1, created: b.created });
  });
  table_('Payments').all().filter(function (p) { return p.vendor_id === vendorId; }).forEach(function (p) {
    const extra = [p.method, p.reference].filter(String).join(' / ');
    entries.push({ date: p.payment_date, type: 'payment', ref: p.receipt_no, ref_id: p.bill_id, description: 'Payment against ' + p.bill_no + (extra ? ' (' + extra + ')' : ''), debit: 0, credit: r2_(p.amount), sort: 2, created: p.created });
  });
  entries.sort(function (a, b) {
    return (a.type === 'opening' ? -1 : b.type === 'opening' ? 1 : 0) || String(a.date).localeCompare(String(b.date)) || a.sort - b.sort || String(a.created).localeCompare(String(b.created));
  });
  let balance = 0, opening = 0;
  const rows = [];
  entries.forEach(function (e) {
    balance = r2_(balance + e.debit - e.credit);
    if (range.from && (e.type === 'opening' || e.date < range.from)) { opening = balance; return; }
    if (range.to && e.date > range.to) return;
    rows.push({ date: e.date, type: e.type, ref: e.ref, ref_id: e.ref_id || '', description: e.description, debit: e.debit, credit: e.credit, balance: balance });
  });
  if (range.from) rows.unshift({ date: range.from, type: 'opening', ref: '', ref_id: '', description: 'Balance brought forward', debit: opening > 0 ? opening : 0, credit: opening < 0 ? -opening : 0, balance: opening });
  const totals = rows.reduce(function (a, r) { return { debit: r2_(a.debit + r.debit), credit: r2_(a.credit + r.credit) }; }, { debit: 0, credit: 0 });
  return { vendor: vendor, from: range.from || null, to: range.to || null, rows: rows, totals: totals, closing_balance: rows.length ? rows[rows.length - 1].balance : opening };
}

function dashboard_() {
  const t = today_();
  const monthStart = t.slice(0, 8) + '01';
  const bills = table_('Bills').all().map(normBill_);
  const pays = table_('Payments').all().map(normPay_);
  const open = bills.filter(function (b) { return b.status !== 'paid'; });
  const vendors = listVendors_().map(function (v) {
    return Object.assign(v, { receivable: v.balance, open_bills: open.filter(function (b) { return b.vendor_id === v.id; }).length });
  }).filter(function (v) { return v.receivable !== 0 || v.billed > 0; }).sort(function (a, b) { return b.receivable - a.receivable; });
  const overdue = open.filter(function (b) { return b.due_date && b.due_date < t; });
  const sum = function (list, k) { return r2_(list.reduce(function (a, x) { return a + Number(x[k]); }, 0)); };
  const byCreated = function (a, b) { return String(b.created).localeCompare(String(a.created)); };
  return {
    total_receivable: sum(vendors, 'receivable'), total_billed: sum(vendors, 'billed'), total_received: sum(vendors, 'received'),
    open_bills: open.length, overdue: { count: overdue.length, amount: sum(overdue, 'balance') },
    month: { billed: sum(bills.filter(function (b) { return b.bill_date >= monthStart; }), 'total'), received: sum(pays.filter(function (p) { return p.payment_date >= monthStart; }), 'amount') },
    vendors: vendors, recent_bills: bills.sort(byCreated).slice(0, 5), recent_payments: pays.sort(byCreated).slice(0, 5),
  };
}

// ===================== PDF (HTML -> PDF, done by Google) =====================
function pdfShell_(s, title, metaLines, partyLabel, party, bodyHtml) {
  const logo = /^data:image\/(png|jpe?g);base64,/i.test(s.company_logo || '') ? '<img src="' + s.company_logo + '" style="max-height:60px;max-width:120px;margin-right:12px">' : '';
  return '<html><head><style>' +
    '*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#111;margin:28px}' +
    '.hd{display:flex;justify-content:space-between;border-bottom:2px solid #1f4e79;padding-bottom:10px;margin-bottom:14px}' +
    '.co{font-size:18px;font-weight:bold}.muted{color:#555}.title{font-size:22px;font-weight:bold;color:#1f4e79;text-align:right}' +
    'table{width:100%;border-collapse:collapse;margin-top:8px}th{background:#1f4e79;color:#fff;text-align:left;padding:6px;font-size:10px}' +
    'td{padding:6px;border-bottom:1px solid #ddd}tr:nth-child(even) td{background:#f2f6fa}.r{text-align:right}' +
    '.tot{width:260px;margin-left:auto;margin-top:10px}.tot td{border:0;background:none!important;padding:3px 6px;font-size:11px}.big td{font-weight:bold;font-size:13px;border-top:1px solid #111}' +
    '.lbl{color:#1f4e79;font-weight:bold;font-size:10px;margin-top:6px}.foot{text-align:center;color:#666;font-style:italic;margin-top:30px}' +
    '</style></head><body>' +
    '<table style="margin:0"><tr><td style="border:0;background:none;padding:0;vertical-align:top">' + logo +
    '<div class="co">' + esc_(s.company_name) + '</div><div class="muted">' + [s.company_address, s.company_phone, s.company_email].filter(String).map(esc_).join('<br>') + '</div></td>' +
    '<td style="border:0;background:none;padding:0;vertical-align:top;text-align:right"><div class="title">' + title + '</div>' + metaLines.map(function (m) { return '<div>' + esc_(m[0]) + ': ' + esc_(m[1]) + '</div>'; }).join('') + '</td></tr></table>' +
    '<div style="border-bottom:2px solid #1f4e79;margin:8px 0 12px"></div>' +
    '<div class="lbl">' + partyLabel + '</div><div style="font-weight:bold;font-size:13px">' + esc_(party.name) + '</div><div class="muted">' + [party.address, party.phone, party.email].filter(String).map(esc_).join('<br>') + '</div>' +
    bodyHtml + '</body></html>';
}
function totalsHtml_(lines) {
  return '<table class="tot">' + lines.map(function (l) { return '<tr class="' + (l[2] ? 'big' : '') + '"><td class="r">' + esc_(l[0]) + '</td><td class="r">' + esc_(l[1]) + '</td></tr>'; }).join('') + '</table>';
}
function toPdf_(html, filename) {
  return Utilities.newBlob(html, 'text/html', filename.replace(/\.pdf$/, '.html')).getAs('application/pdf').setName(filename);
}
function billHtml_(b, s) {
  const cur = s.currency;
  let body = '<table><tr><th>#</th><th>Item</th><th class="r">Qty</th><th class="r">Rate (' + esc_(cur) + ')</th><th class="r">Amount (' + esc_(cur) + ')</th></tr>' +
    b.items.map(function (it, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc_(it.item_name) + '</td><td class="r">' + it.qty + '</td><td class="r">' + money_(it.rate) + '</td><td class="r">' + money_(it.amount) + '</td></tr>'; }).join('') + '</table>';
  const lines = [['Subtotal', money_(b.subtotal)]];
  if (b.discount) lines.push(['Discount', '-' + money_(b.discount)]);
  if (b.tax_percent) lines.push(['Tax (' + b.tax_percent + '%)', money_(b.tax_amount)]);
  lines.push(['Total (' + cur + ')', money_(b.total), true]);
  if (b.paid) { lines.push(['Paid', money_(b.paid)]); lines.push(['Balance (' + cur + ')', money_(b.total - b.paid), true]); }
  body += totalsHtml_(lines);
  if (b.notes) body += '<div class="lbl">Notes</div><div>' + esc_(b.notes) + '</div>';
  if (s.bill_footer) body += '<div class="foot">' + esc_(s.bill_footer) + '</div>';
  return pdfShell_(s, 'BILL', [['Bill No', b.bill_no], ['Date', b.bill_date]].concat(b.due_date ? [['Due Date', b.due_date]] : []), 'BILL TO',
    { name: b.vendor_name, address: b.vendor_address, phone: b.vendor_phone, email: b.vendor_email }, body);
}
function billPdfBlob_(b) { return toPdf_(billHtml_(b, getSettings_()), b.bill_no + '.pdf'); }
function receiptPdfBlob_(p, b) {
  const s = getSettings_();
  const cur = s.currency;
  let body = '<table><tr><th>Against Bill</th><th>Bill Date</th><th>Method</th><th>Reference</th><th class="r">Amount (' + esc_(cur) + ')</th></tr>' +
    '<tr><td>' + esc_(b.bill_no) + '</td><td>' + esc_(b.bill_date) + '</td><td>' + esc_(p.method) + '</td><td>' + esc_(p.reference) + '</td><td class="r">' + money_(p.amount) + '</td></tr></table>';
  body += totalsHtml_([['Bill Total', money_(b.total)], ['Total Received', money_(b.paid)], ['Balance (' + cur + ')', money_(b.total - b.paid), true]]);
  if (p.notes) body += '<div class="muted">' + esc_(p.notes) + '</div>';
  return toPdf_(pdfShell_(s, 'PAYMENT RECEIPT', [['Receipt No', p.receipt_no], ['Date', p.payment_date]], 'RECEIVED FROM',
    { name: b.vendor_name, address: b.vendor_address, phone: b.vendor_phone, email: b.vendor_email }, body), p.receipt_no + '.pdf');
}
function ledgerPdfBlob_(l) {
  const s = getSettings_();
  const v = l.vendor;
  let body = '<table><tr><th>Date</th><th>Ref</th><th>Description</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr>' +
    l.rows.map(function (r) { return '<tr><td>' + esc_(r.date) + '</td><td>' + esc_(r.ref) + '</td><td>' + esc_(r.description) + '</td><td class="r">' + (r.debit ? money_(r.debit) : '') + '</td><td class="r">' + (r.credit ? money_(r.credit) : '') + '</td><td class="r">' + money_(r.balance) + '</td></tr>'; }).join('') + '</table>';
  body += totalsHtml_([['Total Debit', money_(l.totals.debit)], ['Total Credit', money_(l.totals.credit)], ['Receivable (' + s.currency + ')', money_(l.closing_balance), true]]);
  const period = l.from || l.to ? (l.from || 'Start') + ' to ' + (l.to || 'Today') : 'All dates';
  return toPdf_(pdfShell_(s, 'VENDOR LEDGER', [['Period', period], ['Printed', today_()]], 'VENDOR', v, body), 'Ledger.pdf');
}

// ===================== Excel =====================
function ledgerXlsx_(l) {
  const s = getSettings_();
  const tmp = SpreadsheetApp.create('Ledger export ' + l.vendor.name);
  try {
    const sh = tmp.getSheets()[0];
    sh.setName('Ledger');
    sh.getRange('A1').setValue(s.company_name).setFontWeight('bold').setFontSize(14);
    sh.getRange('A2').setValue('Vendor Ledger: ' + l.vendor.name).setFontWeight('bold');
    sh.getRange('A3').setValue('Period: ' + (l.from || 'Start') + ' to ' + (l.to || 'Today'));
    const head = [['Date', 'Ref', 'Description', 'Debit', 'Credit', 'Balance']];
    sh.getRange(5, 1, 1, 6).setValues(head).setFontWeight('bold').setBackground('#1f4e79').setFontColor('#ffffff');
    const data = l.rows.map(function (r) { return [r.date, r.ref, r.description, r.debit || '', r.credit || '', r.balance]; });
    data.push(['', '', 'Total', l.totals.debit, l.totals.credit, l.closing_balance]);
    sh.getRange(6, 1, data.length, 1).setNumberFormat('@');
    sh.getRange(6, 1, data.length, 6).setValues(data);
    sh.getRange(6, 4, data.length, 3).setNumberFormat('#,##0.00');
    sh.getRange(5 + data.length, 1, 1, 6).setFontWeight('bold');
    sh.setColumnWidth(3, 320);
    SpreadsheetApp.flush();
    const url = 'https://docs.google.com/spreadsheets/d/' + tmp.getId() + '/export?format=xlsx';
    return UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getContent();
  } finally {
    DriveApp.getFileById(tmp.getId()).setTrashed(true);
  }
}

// ===================== Email (Gmail, same thread for payments) =====================
function checkGmail_() {
  if (typeof Gmail === 'undefined') throw new Error('Gmail service is not added. In Apps Script: Services (+) > Gmail API > Add, then deploy again.');
}
function b64utf8_(s) { return Utilities.base64Encode(s, Utilities.Charset.UTF_8); }
function encHeader_(s) { return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64utf8_(s) + '?='; }
function wrap76_(s) { return s.replace(/(.{76})/g, '$1\r\n'); }

function buildMime_(m) {
  const boundary = 'bm_' + Utilities.getUuid().replace(/-/g, '');
  const h = [];
  if (m.from) h.push('From: ' + m.from);
  h.push('To: ' + m.to);
  if (m.cc) h.push('Cc: ' + m.cc);
  h.push('Subject: ' + encHeader_(m.subject));
  if (m.inReplyTo) h.push('In-Reply-To: ' + m.inReplyTo);
  if (m.references && m.references.length) h.push('References: ' + m.references.join(' '));
  h.push('MIME-Version: 1.0');
  h.push('Content-Type: multipart/mixed; boundary="' + boundary + '"');
  const parts = ['--' + boundary + '\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap76_(b64utf8_(m.text || ''))];
  (m.attachments || []).forEach(function (a) {
    parts.push('--' + boundary + '\r\nContent-Type: application/pdf; name="' + a.getName() + '"\r\nContent-Disposition: attachment; filename="' + a.getName() + '"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap76_(Utilities.base64Encode(a.getBytes())));
  });
  return h.join('\r\n') + '\r\n\r\n' + parts.join('\r\n') + '\r\n--' + boundary + '--\r\n';
}

function gmailSend_(mime, threadId) {
  checkGmail_();
  const resource = { raw: Utilities.base64EncodeWebSafe(mime, Utilities.Charset.UTF_8) };
  if (threadId) resource.threadId = threadId;
  const sent = Gmail.Users.Messages.send(resource, 'me');
  let messageId = '';
  try {
    const meta = Gmail.Users.Messages.get('me', sent.id, { format: 'metadata', metadataHeaders: ['Message-ID'] });
    (meta.payload.headers || []).forEach(function (x) { if (String(x.name).toLowerCase() === 'message-id') messageId = x.value; });
  } catch (e) { /* ignore */ }
  return { id: sent.id, threadId: sent.threadId, messageId: messageId };
}

function fromHeader_(s) {
  const me = myEmail_();
  const name = String(s.company_name || '').replace(/["\r\n]/g, '');
  return name ? (/^[\x20-\x7e]*$/.test(name) ? '"' + name + '"' : encHeader_(name)) + ' <' + me + '>' : me;
}
function logEmail_(e) {
  table_('EmailLog').insert({ time: new Date().toISOString(), kind: e.kind, ref: e.ref, to: e.to || '', cc: e.cc || '', subject: e.subject || '', status: e.status, error: e.error || '' });
}

function sendBillEmail_(billId) {
  const s = getSettings_();
  const b = getBill_(billId);
  const fail = function (msg) {
    table_('Bills').update(billId, { email_status: 'failed', email_error: msg });
    logEmail_({ kind: 'bill', ref: b.bill_no, to: b.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!b.vendor_email) return fail('Vendor has no email address');
  const vars = { company_name: s.company_name, vendor_name: b.vendor_name, bill_no: b.bill_no, bill_date: b.bill_date, due_date: b.due_date, total: money_(b.total), currency: s.currency };
  const subject = b.email_subject || fill_(s.bill_email_subject, vars);
  const cc = s.cc_self === 'yes' && s.company_email && s.company_email.toLowerCase() !== myEmail_().toLowerCase() ? s.company_email : '';
  let sent;
  try {
    sent = gmailSend_(buildMime_({
      from: fromHeader_(s), to: b.vendor_email, cc: cc, subject: subject, text: fill_(s.bill_email_body, vars),
      inReplyTo: b.message_id, references: b.message_id ? [b.message_id] : [], attachments: [billPdfBlob_(b)],
    }), b.thread_id);
  } catch (e) {
    return fail(String(e.message || e));
  }
  table_('Bills').update(billId, { email_status: 'sent', email_error: '', email_subject: subject, message_id: b.message_id || sent.messageId, thread_id: b.thread_id || sent.threadId });
  logEmail_({ kind: 'bill', ref: b.bill_no, to: b.vendor_email, cc: cc, subject: subject, status: 'sent' });
  return { ok: true };
}

function sendPaymentEmail_(paymentId) {
  const s = getSettings_();
  const p = getPayment_(paymentId);
  const b = getBill_(p.bill_id);
  const fail = function (msg) {
    table_('Payments').update(paymentId, { email_status: 'failed', email_error: msg });
    logEmail_({ kind: 'payment', ref: p.receipt_no, to: b.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!b.vendor_email) return fail('Vendor has no email address');
  const vars = {
    company_name: s.company_name, vendor_name: b.vendor_name, bill_no: b.bill_no, bill_date: b.bill_date, receipt_no: p.receipt_no,
    payment_date: p.payment_date, amount: money_(p.amount), total: money_(b.total), paid: money_(b.paid), balance: money_(b.total - b.paid), method: p.method, currency: s.currency,
  };
  const base = b.email_subject || fill_(s.bill_email_subject, vars);
  const subject = /^re:/i.test(base) ? base : 'Re: ' + base;
  const refs = [b.message_id].concat(b.payments.filter(function (x) { return x.id !== paymentId && x.message_id; }).map(function (x) { return x.message_id; })).filter(String);
  // Payment confirmation goes to the vendor AND to us.
  const cc = s.company_email && s.company_email.toLowerCase() !== myEmail_().toLowerCase() ? s.company_email : '';
  let sent;
  try {
    sent = gmailSend_(buildMime_({
      from: fromHeader_(s), to: b.vendor_email, cc: cc, subject: subject, text: fill_(s.payment_email_body, vars),
      inReplyTo: refs[refs.length - 1], references: refs, attachments: [receiptPdfBlob_(p, b)],
    }), b.thread_id);
  } catch (e) {
    return fail(String(e.message || e));
  }
  table_('Payments').update(paymentId, { email_status: 'sent', email_error: '', message_id: sent.messageId });
  logEmail_({ kind: 'payment', ref: p.receipt_no, to: b.vendor_email, cc: cc, subject: subject, status: 'sent' });
  return { ok: true };
}
