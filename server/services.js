// Business logic: bills, payments, ledger, dashboard.
const { db, tx, getSettings, nextNumber } = require('./db');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------- Vendors ----------
function getVendor(id) {
  const v = db.prepare('SELECT * FROM vendors WHERE id = ?').get(id);
  if (!v) throw new HttpError(404, 'Vendor not found');
  return v;
}

function saveVendor(data, id) {
  const name = String(data.name || '').trim();
  if (!name) throw new HttpError(400, 'Vendor name is required');
  const vals = [
    name,
    String(data.email || '').trim(),
    String(data.phone || '').trim(),
    String(data.address || '').trim(),
    r2(data.opening_balance),
    data.opening_date || null,
    data.active === undefined ? 1 : data.active ? 1 : 0,
  ];
  if (id) {
    getVendor(id);
    db.prepare(
      'UPDATE vendors SET name=?, email=?, phone=?, address=?, opening_balance=?, opening_date=?, active=? WHERE id=?'
    ).run(...vals, id);
    return getVendor(id);
  }
  const res = db
    .prepare(
      'INSERT INTO vendors (name, email, phone, address, opening_balance, opening_date, active) VALUES (?,?,?,?,?,?,?)'
    )
    .run(...vals);
  return getVendor(Number(res.lastInsertRowid));
}

// ---------- Bills ----------
function getBill(id) {
  const bill = db
    .prepare(
      `SELECT b.*, v.name AS vendor_name, v.email AS vendor_email, v.phone AS vendor_phone, v.address AS vendor_address
       FROM bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.id = ?`
    )
    .get(id);
  if (!bill) throw new HttpError(404, 'Bill not found');
  bill.items = db.prepare('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id').all(id);
  bill.payments = db.prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY payment_date, id').all(id);
  bill.balance = r2(bill.total - bill.paid);
  return bill;
}

function normaliseItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, 'Add at least one item');
  return items.map((it, i) => {
    const name = String(it.item_name || it.name || '').trim();
    const qty = Number(it.qty);
    const rate = Number(it.rate);
    if (!name) throw new HttpError(400, `Item ${i + 1}: name is required`);
    if (!(qty > 0)) throw new HttpError(400, `Item ${i + 1}: quantity must be more than 0`);
    if (!(rate >= 0)) throw new HttpError(400, `Item ${i + 1}: rate is invalid`);
    return { item_name: name, qty, rate: r2(rate), amount: r2(qty * rate) };
  });
}

function createBill(data) {
  const vendor = getVendor(Number(data.vendor_id));
  const items = normaliseItems(data.items);
  const s = getSettings();
  const bill_date = data.bill_date || today();
  const due_date = data.due_date || addDays(bill_date, parseInt(s.default_due_days || '0', 10) || 0);
  const subtotal = r2(items.reduce((a, it) => a + it.amount, 0));
  const tax_percent = data.tax_percent === undefined || data.tax_percent === '' ? Number(s.default_tax_percent) || 0 : Number(data.tax_percent) || 0;
  const discount = r2(data.discount);
  const tax_amount = r2(((subtotal - discount) * tax_percent) / 100);
  const total = r2(subtotal - discount + tax_amount);
  if (total < 0) throw new HttpError(400, 'Total cannot be negative');

  return tx(() => {
    const bill_no = nextNumber('bill');
    const res = db
      .prepare(
        `INSERT INTO bills (bill_no, bill_date, due_date, vendor_id, notes, subtotal, tax_percent, tax_amount, discount, total, paid, status)
         VALUES (?,?,?,?,?,?,?,?,?,?,0,?)`
      )
      .run(bill_no, bill_date, due_date, vendor.id, data.notes || '', subtotal, tax_percent, tax_amount, discount, total, total > 0 ? 'unpaid' : 'paid');
    const billId = Number(res.lastInsertRowid);
    const ins = db.prepare('INSERT INTO bill_items (bill_id, item_name, qty, rate, amount) VALUES (?,?,?,?,?)');
    for (const it of items) ins.run(billId, it.item_name, it.qty, it.rate, it.amount);
    return getBill(billId);
  });
}

function refreshBillStatus(billId) {
  const b = db.prepare('SELECT total FROM bills WHERE id = ?').get(billId);
  const paid = r2(db.prepare('SELECT COALESCE(SUM(amount),0) AS p FROM payments WHERE bill_id = ?').get(billId).p);
  const status = paid <= 0 ? (b.total > 0 ? 'unpaid' : 'paid') : paid >= b.total ? 'paid' : 'partial';
  db.prepare('UPDATE bills SET paid = ?, status = ? WHERE id = ?').run(paid, status, billId);
}

function deleteBill(id) {
  const bill = getBill(id);
  if (bill.payments.length) throw new HttpError(400, 'This bill has payments. Delete the payments first.');
  db.prepare('DELETE FROM bills WHERE id = ?').run(id);
}

function listBills({ status, vendor_id, q, from, to } = {}) {
  const where = [];
  const args = [];
  if (status === 'receivable') where.push("b.status IN ('unpaid','partial')");
  else if (status) {
    where.push('b.status = ?');
    args.push(status);
  }
  if (vendor_id) {
    where.push('b.vendor_id = ?');
    args.push(Number(vendor_id));
  }
  if (from) {
    where.push('b.bill_date >= ?');
    args.push(from);
  }
  if (to) {
    where.push('b.bill_date <= ?');
    args.push(to);
  }
  if (q) {
    where.push('(b.bill_no LIKE ? OR v.name LIKE ?)');
    args.push(`%${q}%`, `%${q}%`);
  }
  const sql = `SELECT b.id, b.bill_no, b.bill_date, b.due_date, b.vendor_id, v.name AS vendor_name, b.total, b.paid,
      ROUND(b.total - b.paid, 2) AS balance, b.status, b.email_status
    FROM bills b JOIN vendors v ON v.id = b.vendor_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY b.bill_date DESC, b.id DESC`;
  return db.prepare(sql).all(...args);
}

// ---------- Payments ----------
function getPayment(id) {
  const p = db
    .prepare(
      `SELECT p.*, b.bill_no, v.name AS vendor_name, v.email AS vendor_email
       FROM payments p JOIN bills b ON b.id = p.bill_id JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ?`
    )
    .get(id);
  if (!p) throw new HttpError(404, 'Payment not found');
  return p;
}

function createPayment(data) {
  const bill = getBill(Number(data.bill_id));
  const amount = r2(data.amount);
  if (!(amount > 0)) throw new HttpError(400, 'Amount must be more than 0');
  if (amount > bill.balance + 0.001)
    throw new HttpError(400, `Amount is more than the bill balance (${bill.balance})`);
  return tx(() => {
    const receipt_no = nextNumber('receipt');
    const res = db
      .prepare(
        `INSERT INTO payments (receipt_no, bill_id, vendor_id, payment_date, amount, method, reference, notes)
         VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(receipt_no, bill.id, bill.vendor_id, data.payment_date || today(), amount, data.method || 'Cash', data.reference || '', data.notes || '');
    refreshBillStatus(bill.id);
    return getPayment(Number(res.lastInsertRowid));
  });
}

function deletePayment(id) {
  const p = getPayment(id);
  tx(() => {
    db.prepare('DELETE FROM payments WHERE id = ?').run(id);
    refreshBillStatus(p.bill_id);
  });
}

function listPayments({ vendor_id, from, to } = {}) {
  const where = [];
  const args = [];
  if (vendor_id) {
    where.push('p.vendor_id = ?');
    args.push(Number(vendor_id));
  }
  if (from) {
    where.push('p.payment_date >= ?');
    args.push(from);
  }
  if (to) {
    where.push('p.payment_date <= ?');
    args.push(to);
  }
  return db
    .prepare(
      `SELECT p.id, p.receipt_no, p.payment_date, p.amount, p.method, p.reference, p.email_status,
         b.id AS bill_id, b.bill_no, v.id AS vendor_id, v.name AS vendor_name
       FROM payments p JOIN bills b ON b.id = p.bill_id JOIN vendors v ON v.id = p.vendor_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.payment_date DESC, p.id DESC`
    )
    .all(...args);
}

// ---------- Ledger ----------
/**
 * Vendor ledger. Debit = bill issued (vendor owes us), Credit = payment received.
 * Balance = amount still receivable from vendor.
 */
function vendorLedger(vendorId, { from, to } = {}) {
  const vendor = getVendor(vendorId);
  const entries = [];
  if (vendor.opening_balance) {
    entries.push({
      date: vendor.opening_date || '',
      type: 'opening',
      ref: '',
      description: 'Opening balance',
      debit: vendor.opening_balance > 0 ? vendor.opening_balance : 0,
      credit: vendor.opening_balance < 0 ? -vendor.opening_balance : 0,
      sort: 0,
    });
  }
  for (const b of db.prepare('SELECT id, bill_no, bill_date, total, created_at FROM bills WHERE vendor_id = ?').all(vendorId)) {
    entries.push({ date: b.bill_date, type: 'bill', ref: b.bill_no, ref_id: b.id, description: `Bill ${b.bill_no}`, debit: b.total, credit: 0, sort: 1, created: b.created_at });
  }
  for (const p of db
    .prepare(
      'SELECT p.id, p.receipt_no, p.payment_date, p.amount, p.method, p.reference, p.created_at, b.bill_no FROM payments p JOIN bills b ON b.id = p.bill_id WHERE p.vendor_id = ?'
    )
    .all(vendorId)) {
    const extra = [p.method, p.reference].filter(Boolean).join(' / ');
    entries.push({
      date: p.payment_date,
      type: 'payment',
      ref: p.receipt_no,
      ref_id: p.id,
      description: `Payment against ${p.bill_no}${extra ? ' (' + extra + ')' : ''}`,
      debit: 0,
      credit: p.amount,
      sort: 2,
      created: p.created_at,
    });
  }
  entries.sort((a, b) => (a.type === 'opening' ? -1 : b.type === 'opening' ? 1 : 0) || a.date.localeCompare(b.date) || a.sort - b.sort || String(a.created || '').localeCompare(String(b.created || '')));

  let balance = 0;
  let opening = 0;
  const rows = [];
  for (const e of entries) {
    balance = r2(balance + e.debit - e.credit);
    if (from && (e.type === 'opening' || e.date < from)) {
      opening = balance;
      continue;
    }
    if (to && e.date > to) continue;
    rows.push({ ...e, balance });
  }
  if (from) {
    rows.unshift({ date: from, type: 'opening', ref: '', description: 'Balance brought forward', debit: opening > 0 ? opening : 0, credit: opening < 0 ? -opening : 0, balance: opening });
  }
  // when there's a "from" filter, the first row already carries the brought-forward balance
  const totals = rows.reduce(
    (a, r) => ({ debit: r2(a.debit + r.debit), credit: r2(a.credit + r.credit) }),
    { debit: 0, credit: 0 }
  );
  const closing = rows.length ? rows[rows.length - 1].balance : opening;
  rows.forEach((r) => {
    delete r.sort;
    delete r.created;
  });
  return { vendor, from: from || null, to: to || null, rows, totals, closing_balance: closing };
}

// ---------- Dashboard ----------
function dashboard() {
  const vendors = db
    .prepare(
      `SELECT v.id, v.name, v.email, v.opening_balance,
         COALESCE((SELECT SUM(total) FROM bills WHERE vendor_id = v.id),0) AS billed,
         COALESCE((SELECT SUM(amount) FROM payments WHERE vendor_id = v.id),0) AS received,
         (SELECT COUNT(*) FROM bills WHERE vendor_id = v.id AND status IN ('unpaid','partial')) AS open_bills,
         (SELECT MIN(due_date) FROM bills WHERE vendor_id = v.id AND status IN ('unpaid','partial')) AS oldest_due
       FROM vendors v ORDER BY v.name`
    )
    .all()
    .map((v) => ({ ...v, billed: r2(v.billed), received: r2(v.received), receivable: r2(v.opening_balance + v.billed - v.received) }));
  const t = today();
  const overdue = db
    .prepare("SELECT COUNT(*) AS c, COALESCE(SUM(total - paid),0) AS amt FROM bills WHERE status IN ('unpaid','partial') AND due_date < ?")
    .get(t);
  const monthStart = t.slice(0, 8) + '01';
  const month = {
    billed: r2(db.prepare('SELECT COALESCE(SUM(total),0) AS s FROM bills WHERE bill_date >= ?').get(monthStart).s),
    received: r2(db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE payment_date >= ?').get(monthStart).s),
  };
  return {
    total_receivable: r2(vendors.reduce((a, v) => a + v.receivable, 0)),
    total_billed: r2(vendors.reduce((a, v) => a + v.billed, 0)),
    total_received: r2(vendors.reduce((a, v) => a + v.received, 0)),
    open_bills: vendors.reduce((a, v) => a + v.open_bills, 0),
    overdue: { count: overdue.c, amount: r2(overdue.amt) },
    month,
    vendors: vendors.filter((v) => v.receivable !== 0 || v.billed > 0).sort((a, b) => b.receivable - a.receivable),
    recent_bills: listBills().slice(0, 5),
    recent_payments: listPayments().slice(0, 5),
  };
}

module.exports = {
  HttpError,
  r2,
  today,
  getVendor,
  saveVendor,
  getBill,
  createBill,
  deleteBill,
  listBills,
  getPayment,
  createPayment,
  deletePayment,
  listPayments,
  vendorLedger,
  dashboard,
};
