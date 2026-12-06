// Pure business logic (no Firebase, no DOM) so it can be unit-tested in Node.

export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const today = () => new Date().toISOString().slice(0, 10);
export const money = (n) =>
  (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
}

export function formatNumber(prefix, n, pad) {
  return (prefix || '') + String(n).padStart(Number(pad) || 0, '0');
}

/** Validate items and compute bill totals. Throws Error with a readable message. */
export function computeBill({ items, discount = 0, tax_percent = 0 }) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('Add at least one item');
  const clean = items.map((it, i) => {
    const item_name = String(it.item_name || '').trim();
    const qty = Number(it.qty);
    const rate = Number(it.rate);
    if (!item_name) throw new Error(`Item ${i + 1}: name is required`);
    if (!(qty > 0)) throw new Error(`Item ${i + 1}: quantity must be more than 0`);
    if (!(rate >= 0) || it.rate === '' || it.rate == null) throw new Error(`Item ${i + 1}: rate is required`);
    return { item_name, qty, rate: r2(rate), amount: r2(qty * rate) };
  });
  const subtotal = r2(clean.reduce((a, it) => a + it.amount, 0));
  const disc = r2(discount);
  const tp = Number(tax_percent) || 0;
  const tax_amount = r2(((subtotal - disc) * tp) / 100);
  const total = r2(subtotal - disc + tax_amount);
  if (total < 0) throw new Error('Total cannot be negative');
  return { items: clean, subtotal, discount: disc, tax_percent: tp, tax_amount, total };
}

export function billStatus(total, paid) {
  if (paid <= 0) return total > 0 ? 'unpaid' : 'paid';
  return paid >= total - 0.001 ? 'paid' : 'partial';
}

/**
 * Vendor ledger. Debit = bill (vendor owes us), Credit = payment received.
 * bills: [{id,bill_no,bill_date,total,created}], payments: [{id,receipt_no,bill_no,payment_date,amount,method,reference,created}]
 */
export function buildLedger(vendor, bills, payments, { from, to } = {}) {
  const entries = [];
  const ob = r2(vendor.opening_balance);
  if (ob) {
    entries.push({ date: vendor.opening_date || '', type: 'opening', ref: '', description: 'Opening balance', debit: ob > 0 ? ob : 0, credit: ob < 0 ? -ob : 0, sort: 0 });
  }
  for (const b of bills) {
    entries.push({ date: b.bill_date, type: 'bill', ref: b.bill_no, ref_id: b.id, description: `Bill ${b.bill_no}`, debit: r2(b.total), credit: 0, sort: 1, created: b.created || 0 });
  }
  for (const p of payments) {
    const extra = [p.method, p.reference].filter(Boolean).join(' / ');
    entries.push({
      date: p.payment_date, type: 'payment', ref: p.receipt_no, ref_id: p.bill_id,
      description: `Payment against ${p.bill_no}${extra ? ' (' + extra + ')' : ''}`,
      debit: 0, credit: r2(p.amount), sort: 2, created: p.created || 0,
    });
  }
  entries.sort(
    (a, b) =>
      (a.type === 'opening' ? -1 : b.type === 'opening' ? 1 : 0) ||
      String(a.date).localeCompare(String(b.date)) ||
      a.sort - b.sort ||
      a.created - b.created
  );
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
    const { sort, created, ...row } = e;
    rows.push({ ...row, balance });
  }
  if (from) {
    rows.unshift({ date: from, type: 'opening', ref: '', description: 'Balance brought forward', debit: opening > 0 ? opening : 0, credit: opening < 0 ? -opening : 0, balance: opening });
  }
  const totals = rows.reduce((a, r) => ({ debit: r2(a.debit + r.debit), credit: r2(a.credit + r.credit) }), { debit: 0, credit: 0 });
  const closing_balance = rows.length ? rows[rows.length - 1].balance : opening;
  return { vendor, from: from || null, to: to || null, rows, totals, closing_balance };
}

export function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// ---------- email (RFC 5322 MIME) ----------
export const utf8b64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
export const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${utf8b64(s)}?=`);
const wrap76 = (s) => s.replace(/(.{76})/g, '$1\r\n');
export const base64url = (s) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function newMessageId(fromEmail, tag) {
  const domain = String(fromEmail || '').split('@')[1] || 'mail.local';
  const rnd = Math.random().toString(36).slice(2, 10);
  return `<${tag}.${Date.now()}.${rnd}@${domain}>`;
}

/**
 * Build a raw MIME message. attachments: [{filename, base64, contentType}]
 * inReplyTo/references make it a reply in the same thread.
 */
export function buildMime({ from, to, cc, subject, text, messageId, inReplyTo, references, attachments = [] }) {
  const boundary = 'bm_' + Math.random().toString(36).slice(2);
  const h = [];
  if (from) h.push(`From: ${from}`);
  h.push(`To: ${to}`);
  if (cc) h.push(`Cc: ${cc}`);
  h.push(`Subject: ${encodeHeader(subject)}`);
  if (messageId) h.push(`Message-ID: ${messageId}`);
  if (inReplyTo) h.push(`In-Reply-To: ${inReplyTo}`);
  if (references && references.length) h.push(`References: ${references.join(' ')}`);
  h.push('MIME-Version: 1.0');
  h.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(utf8b64(text || ''))}`,
    ...attachments.map(
      (a) =>
        `--${boundary}\r\nContent-Type: ${a.contentType || 'application/octet-stream'}; name="${a.filename}"\r\nContent-Disposition: attachment; filename="${a.filename}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(a.base64)}`
    ),
  ];
  return `${h.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n--${boundary}--\r\n`;
}

export const DEFAULT_SETTINGS = {
  company_name: 'My Company',
  company_address: '',
  company_phone: '',
  company_email: '',
  company_logo: '',
  currency: 'Rs.',
  bill_prefix: 'INV-',
  receipt_prefix: 'RCPT-',
  number_padding: 5,
  default_tax_percent: 0,
  default_due_days: 15,
  bill_footer: 'Thank you for your business.',
  mailer_url: '',
  mailer_key: '',
  mailer_email: '',
  auto_email_bill: true,
  auto_email_payment: true,
  cc_self: true,
  bill_email_subject: 'Bill {bill_no} from {company_name}',
  bill_email_body:
    'Dear {vendor_name},\n\nPlease find attached bill {bill_no} dated {bill_date} for {currency} {total}.\n\nRegards,\n{company_name}',
  payment_email_body:
    'Dear {vendor_name},\n\nWe have received {currency} {amount} on {payment_date} against bill {bill_no} (receipt {receipt_no}).\nRemaining balance on this bill: {currency} {balance}.\n\nRegards,\n{company_name}',
};
