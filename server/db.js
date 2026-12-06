// SQLite database (built into Node >= 22.13, no native build needed).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'business.db');

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  address TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  opening_date TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_no TEXT UNIQUE NOT NULL,
  bill_date TEXT NOT NULL,
  due_date TEXT,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  notes TEXT,
  subtotal REAL NOT NULL DEFAULT 0,
  tax_percent REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  paid REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  email_subject TEXT,
  message_id TEXT,
  email_status TEXT DEFAULT 'pending',
  email_error TEXT,
  emailed_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL,
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  amount REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_no TEXT UNIQUE NOT NULL,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  payment_date TEXT NOT NULL,
  amount REAL NOT NULL,
  method TEXT,
  reference TEXT,
  notes TEXT,
  message_id TEXT,
  email_status TEXT DEFAULT 'pending',
  email_error TEXT,
  emailed_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT,
  ref_id INTEGER,
  to_addr TEXT,
  cc_addr TEXT,
  subject TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  status TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bills_vendor ON bills(vendor_id);
CREATE INDEX IF NOT EXISTS idx_payments_bill ON payments(bill_id);
CREATE INDEX IF NOT EXISTS idx_payments_vendor ON payments(vendor_id);
`);

const DEFAULT_SETTINGS = {
  company_name: 'My Company',
  company_address: '',
  company_phone: '',
  company_email: '',
  company_logo: '', // data URL (png/jpeg)
  currency: 'Rs.',
  bill_prefix: 'INV-',
  bill_next_number: '1',
  bill_number_padding: '5',
  receipt_prefix: 'RCPT-',
  receipt_next_number: '1',
  default_tax_percent: '0',
  default_due_days: '15',
  bill_footer: 'Thank you for your business.',
  smtp_host: '',
  smtp_port: '587',
  smtp_secure: '0', // 1 = SSL (port 465), 0 = STARTTLS
  smtp_user: '',
  smtp_pass: '',
  from_name: '',
  from_email: '',
  send_copy_to_self: '1',
  auto_email_bill: '1',
  auto_email_payment: '1',
  bill_email_subject: 'Bill {bill_no} from {company_name}',
  bill_email_body:
    'Dear {vendor_name},\n\nPlease find attached bill {bill_no} dated {bill_date} for {currency} {total}.\n\nRegards,\n{company_name}',
  payment_email_body:
    'Dear {vendor_name},\n\nWe have received {currency} {amount} on {payment_date} against bill {bill_no} (receipt {receipt_no}).\nRemaining balance on this bill: {currency} {balance}.\n\nRegards,\n{company_name}',
};

const insertDefault = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertDefault.run(k, v);

function getSettings() {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

function setSettings(obj) {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [k, v] of Object.entries(obj)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    stmt.run(k, v == null ? '' : String(v));
  }
}

function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Reserve the next sequential number for 'bill' or 'receipt'. Call inside tx(). */
function nextNumber(kind) {
  const s = getSettings();
  const prefix = s[`${kind}_prefix`] || '';
  const pad = parseInt(s.bill_number_padding || '5', 10) || 0;
  let n = parseInt(s[`${kind}_next_number`] || '1', 10) || 1;
  const table = kind === 'bill' ? 'bills' : 'payments';
  const col = kind === 'bill' ? 'bill_no' : 'receipt_no';
  const exists = db.prepare(`SELECT 1 FROM ${table} WHERE ${col} = ?`);
  let no = prefix + String(n).padStart(pad, '0');
  while (exists.get(no)) {
    n += 1;
    no = prefix + String(n).padStart(pad, '0');
  }
  setSettings({ [`${kind}_next_number`]: String(n + 1) });
  return no;
}

function previewNextNumber(kind) {
  const s = getSettings();
  const pad = parseInt(s.bill_number_padding || '5', 10) || 0;
  return (s[`${kind}_prefix`] || '') + String(parseInt(s[`${kind}_next_number`] || '1', 10)).padStart(pad, '0');
}

module.exports = { db, tx, getSettings, setSettings, nextNumber, previewNextNumber, DEFAULT_SETTINGS, DATA_DIR };
