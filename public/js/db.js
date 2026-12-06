// Firestore data layer. Every money change runs in a transaction so totals stay correct.
import {
  initializeApp, getAuth, connectAuthEmulator, initializeFirestore, connectFirestoreEmulator,
  persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, runTransaction,
  query, where, orderBy, limit, increment,
} from '../vendor/firebase.js';
import { r2, today, addDays, formatNumber, computeBill, billStatus, buildLedger, DEFAULT_SETTINGS } from './logic.js';

export let auth, fs;
export const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);

export async function initFirebase() {
  let config;
  try {
    // Firebase Hosting (and its emulator) serve the project config here automatically.
    const res = await fetch('/__/firebase/init.json');
    if (res.ok) config = await res.json();
  } catch { /* ignore */ }
  if (!config) config = (await import('./firebase-config.js')).firebaseConfig;
  if (!config || !config.projectId || String(config.projectId).startsWith('YOUR')) throw new Error('FIREBASE_NOT_CONFIGURED');
  const app = initializeApp(config);
  auth = getAuth(app);
  const useEmu = isLocal && String(config.projectId).startsWith('demo-');
  fs = initializeFirestore(app, useEmu ? {} : { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  if (useEmu) {
    connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(fs, location.hostname, 8080);
  }
  return { emulator: useEmu };
}

const col = (name) => collection(fs, name);
const list = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const now = () => Date.now();

// ---------- access ----------
/** Returns 'member' | 'claimed' (became owner now) | 'denied' */
export async function ensureAccess(email) {
  const ref = doc(fs, 'meta', 'owner');
  const snap = await getDoc(ref);
  const e = String(email || '').toLowerCase();
  if (!snap.exists()) {
    await setDoc(ref, { emails: [e] });
    return 'claimed';
  }
  return snap.data().emails.includes(e) ? 'member' : 'denied';
}
export async function getMembers() {
  return (await getDoc(doc(fs, 'meta', 'owner'))).data().emails;
}
export async function setMembers(emails) {
  await updateDoc(doc(fs, 'meta', 'owner'), { emails: [...new Set(emails.map((x) => x.trim().toLowerCase()).filter(Boolean))] });
}

// ---------- settings ----------
export async function getSettings() {
  const snap = await getDoc(doc(fs, 'meta', 'settings'));
  return { ...DEFAULT_SETTINGS, ...(snap.exists() ? snap.data() : {}) };
}
export async function saveSettings(data) {
  const clean = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in data) clean[k] = data[k];
  await setDoc(doc(fs, 'meta', 'settings'), clean, { merge: true });
}
export async function getCounters() {
  const snap = await getDoc(doc(fs, 'meta', 'counters'));
  return { bill: 1, receipt: 1, ...(snap.exists() ? snap.data() : {}) };
}
export async function setCounters(c) {
  await setDoc(doc(fs, 'meta', 'counters'), { bill: Number(c.bill) || 1, receipt: Number(c.receipt) || 1 }, { merge: true });
}

// ---------- vendors ----------
export async function listVendors() {
  return list(await getDocs(col('vendors'))).sort((a, b) => a.name.localeCompare(b.name));
}
export async function getVendor(id) {
  const s = await getDoc(doc(fs, 'vendors', id));
  if (!s.exists()) throw new Error('Vendor not found');
  return { id: s.id, ...s.data() };
}
export const vendorBalance = (v) => r2((v.opening_balance || 0) + (v.billed || 0) - (v.received || 0));

export async function saveVendor(data, id) {
  const name = String(data.name || '').trim();
  if (!name) throw new Error('Vendor name is required');
  const v = {
    name,
    email: String(data.email || '').trim(),
    phone: String(data.phone || '').trim(),
    address: String(data.address || '').trim(),
    opening_balance: r2(data.opening_balance),
    opening_date: data.opening_date || '',
    active: data.active !== false,
  };
  if (id) {
    await updateDoc(doc(fs, 'vendors', id), v);
    return { id, ...v };
  }
  const ref = await addDoc(col('vendors'), { ...v, billed: 0, received: 0, created: now() });
  return { id: ref.id, ...v };
}
export async function deleteVendor(id) {
  const bills = await getDocs(query(col('bills'), where('vendor_id', '==', id), limit(1)));
  if (!bills.empty) throw new Error('Vendor has bills. Mark it inactive instead.');
  await deleteDoc(doc(fs, 'vendors', id));
}

// ---------- bills ----------
export async function nextNumbersPreview() {
  const [s, c] = await Promise.all([getSettings(), getCounters()]);
  return { bill_no: formatNumber(s.bill_prefix, c.bill, s.number_padding), settings: s };
}

export async function createBill(data) {
  const s = await getSettings();
  const calc = computeBill({ items: data.items, discount: data.discount, tax_percent: data.tax_percent === '' || data.tax_percent == null ? s.default_tax_percent : data.tax_percent });
  const bill_date = data.bill_date || today();
  const due_date = data.due_date || addDays(bill_date, s.default_due_days);
  const billRef = doc(col('bills'));
  return runTransaction(fs, async (tx) => {
    const counterRef = doc(fs, 'meta', 'counters');
    const vendorRef = doc(fs, 'vendors', data.vendor_id);
    const [cSnap, vSnap] = await Promise.all([tx.get(counterRef), tx.get(vendorRef)]);
    if (!vSnap.exists()) throw new Error('Select a vendor');
    const n = (cSnap.exists() && cSnap.data().bill) || 1;
    const v = vSnap.data();
    const bill = {
      bill_no: formatNumber(s.bill_prefix, n, s.number_padding),
      bill_date, due_date,
      vendor_id: vSnap.id, vendor_name: v.name, vendor_email: v.email || '', vendor_phone: v.phone || '', vendor_address: v.address || '',
      notes: data.notes || '',
      ...calc,
      paid: 0,
      status: billStatus(calc.total, 0),
      email_status: 'pending',
      created: now(),
    };
    tx.set(counterRef, { bill: n + 1 }, { merge: true });
    tx.set(billRef, bill);
    tx.update(vendorRef, { billed: increment(calc.total) });
    return { id: billRef.id, ...bill };
  });
}

export async function getBill(id) {
  const s = await getDoc(doc(fs, 'bills', id));
  if (!s.exists()) throw new Error('Bill not found');
  const bill = { id: s.id, ...s.data() };
  bill.payments = list(await getDocs(query(col('payments'), where('bill_id', '==', id)))).sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.created - b.created);
  bill.balance = r2(bill.total - bill.paid);
  return bill;
}

export async function updateBill(id, patch) {
  await updateDoc(doc(fs, 'bills', id), patch);
}

export async function deleteBill(id) {
  await runTransaction(fs, async (tx) => {
    const ref = doc(fs, 'bills', id);
    const b = await tx.get(ref);
    if (!b.exists()) throw new Error('Bill not found');
    if (b.data().paid > 0) throw new Error('This bill has payments. Delete the payments first.');
    tx.delete(ref);
    tx.update(doc(fs, 'vendors', b.data().vendor_id), { billed: increment(-b.data().total) });
  });
}

const withBalance = (b) => ({ ...b, balance: r2(b.total - b.paid) });
const byDateDesc = (a, b) => b.bill_date.localeCompare(a.bill_date) || b.created - a.created;

export async function listBills({ status, vendor_id, q } = {}) {
  let qry;
  if (status === 'receivable') qry = query(col('bills'), where('status', 'in', ['unpaid', 'partial']));
  else if (status) qry = query(col('bills'), where('status', '==', status));
  else if (!vendor_id) qry = query(col('bills'), orderBy('created', 'desc'), limit(300));
  if (vendor_id) qry = query(col('bills'), where('vendor_id', '==', vendor_id));
  let rows = list(await getDocs(qry)).map(withBalance);
  if (vendor_id && status === 'receivable') rows = rows.filter((b) => b.status !== 'paid');
  else if (vendor_id && status) rows = rows.filter((b) => b.status === status);
  if (q) {
    const s = q.toLowerCase();
    rows = rows.filter((b) => b.bill_no.toLowerCase().includes(s) || b.vendor_name.toLowerCase().includes(s));
  }
  return rows.sort(byDateDesc);
}

// ---------- payments ----------
export async function createPayment(data) {
  const amount = r2(data.amount);
  if (!(amount > 0)) throw new Error('Amount must be more than 0');
  const s = await getSettings();
  const payRef = doc(col('payments'));
  return runTransaction(fs, async (tx) => {
    const billRef = doc(fs, 'bills', data.bill_id);
    const counterRef = doc(fs, 'meta', 'counters');
    const [bSnap, cSnap] = await Promise.all([tx.get(billRef), tx.get(counterRef)]);
    if (!bSnap.exists()) throw new Error('Bill not found');
    const b = bSnap.data();
    const balance = r2(b.total - b.paid);
    if (amount > balance + 0.001) throw new Error(`Amount is more than the bill balance (${balance})`);
    const n = (cSnap.exists() && cSnap.data().receipt) || 1;
    const paid = r2(b.paid + amount);
    const p = {
      receipt_no: formatNumber(s.receipt_prefix, n, s.number_padding),
      bill_id: bSnap.id, bill_no: b.bill_no, vendor_id: b.vendor_id, vendor_name: b.vendor_name,
      payment_date: data.payment_date || today(), amount,
      method: data.method || 'Cash', reference: data.reference || '', notes: data.notes || '',
      email_status: 'pending', created: now(),
    };
    tx.set(counterRef, { receipt: n + 1 }, { merge: true });
    tx.set(payRef, p);
    tx.update(billRef, { paid, status: billStatus(b.total, paid) });
    tx.update(doc(fs, 'vendors', b.vendor_id), { received: increment(amount) });
    return { id: payRef.id, ...p };
  });
}

export async function updatePayment(id, patch) {
  await updateDoc(doc(fs, 'payments', id), patch);
}

export async function deletePayment(id) {
  await runTransaction(fs, async (tx) => {
    const ref = doc(fs, 'payments', id);
    const p = await tx.get(ref);
    if (!p.exists()) throw new Error('Payment not found');
    const pd = p.data();
    const billRef = doc(fs, 'bills', pd.bill_id);
    const b = (await tx.get(billRef)).data();
    const paid = r2(b.paid - pd.amount);
    tx.delete(ref);
    tx.update(billRef, { paid, status: billStatus(b.total, paid) });
    tx.update(doc(fs, 'vendors', pd.vendor_id), { received: increment(-pd.amount) });
  });
}

export async function listPayments({ vendor_id, from, to } = {}) {
  const qry = vendor_id ? query(col('payments'), where('vendor_id', '==', vendor_id)) : query(col('payments'), orderBy('payment_date', 'desc'), limit(300));
  return list(await getDocs(qry))
    .filter((p) => (!from || p.payment_date >= from) && (!to || p.payment_date <= to))
    .sort((a, b) => b.payment_date.localeCompare(a.payment_date) || b.created - a.created);
}

// ---------- ledger & dashboard ----------
export async function vendorLedger(vendorId, range = {}) {
  const [vendor, bills, payments] = await Promise.all([
    getVendor(vendorId),
    getDocs(query(col('bills'), where('vendor_id', '==', vendorId))).then(list),
    getDocs(query(col('payments'), where('vendor_id', '==', vendorId))).then(list),
  ]);
  return buildLedger(vendor, bills, payments, range);
}

export async function dashboard() {
  const t = today();
  const monthStart = t.slice(0, 8) + '01';
  const [vendors, open, monthBills, monthPays, recentBills, recentPays] = await Promise.all([
    listVendors(),
    listBills({ status: 'receivable' }),
    getDocs(query(col('bills'), where('bill_date', '>=', monthStart))).then(list),
    getDocs(query(col('payments'), where('payment_date', '>=', monthStart))).then(list),
    getDocs(query(col('bills'), orderBy('created', 'desc'), limit(5))).then(list),
    getDocs(query(col('payments'), orderBy('created', 'desc'), limit(5))).then(list),
  ]);
  const openBy = {};
  for (const b of open) {
    const o = (openBy[b.vendor_id] ||= { count: 0, oldest_due: null });
    o.count += 1;
    if (b.due_date && (!o.oldest_due || b.due_date < o.oldest_due)) o.oldest_due = b.due_date;
  }
  const rows = vendors
    .map((v) => ({ ...v, billed: r2(v.billed), received: r2(v.received), receivable: vendorBalance(v), open_bills: openBy[v.id]?.count || 0 }))
    .filter((v) => v.receivable !== 0 || v.billed > 0)
    .sort((a, b) => b.receivable - a.receivable);
  const overdue = open.filter((b) => b.due_date && b.due_date < t);
  return {
    total_receivable: r2(rows.reduce((a, v) => a + v.receivable, 0)),
    total_billed: r2(rows.reduce((a, v) => a + v.billed, 0)),
    total_received: r2(rows.reduce((a, v) => a + v.received, 0)),
    open_bills: open.length,
    overdue: { count: overdue.length, amount: r2(overdue.reduce((a, b) => a + b.balance, 0)) },
    month: { billed: r2(monthBills.reduce((a, b) => a + b.total, 0)), received: r2(monthPays.reduce((a, p) => a + p.amount, 0)) },
    vendors: rows,
    recent_bills: recentBills.map(withBalance),
    recent_payments: recentPays,
  };
}

// ---------- email log ----------
export async function logEmail(entry) {
  await addDoc(col('email_log'), { ...entry, created: now() });
}
export async function listEmailLog() {
  return list(await getDocs(query(col('email_log'), orderBy('created', 'desc'), limit(30))));
}
