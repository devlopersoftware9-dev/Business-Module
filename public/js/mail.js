// Email through the signed-in user's own Gmail (Gmail API, gmail.send scope).
// Works on Firebase's free plan: the browser talks to Gmail directly, no server needed.
// Payment emails are sent as a reply in the SAME thread as the bill email.
import { GoogleAuthProvider, reauthenticateWithPopup, signInWithPopup } from '../vendor/firebase.js';
import { auth } from './db.js';
import * as db from './db.js';
import { buildMime, base64url, utf8b64, encodeHeader, fillTemplate, newMessageId, money, r2 } from './logic.js';
import { billPdf, receiptPdf, pdfBase64 } from './pdf.js';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const KEY = 'bm_gmail_token';

export function googleProvider() {
  const p = new GoogleAuthProvider();
  p.addScope(GMAIL_SCOPE);
  p.setCustomParameters({ prompt: 'select_account' });
  return p;
}

export function rememberToken(result) {
  const cred = GoogleAuthProvider.credentialFromResult(result);
  if (cred?.accessToken) sessionStorage.setItem(KEY, JSON.stringify({ t: cred.accessToken, exp: Date.now() + 50 * 60 * 1000 }));
}

function cachedToken() {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return v && v.exp > Date.now() ? v.t : null;
  } catch {
    return null;
  }
}

export const hasGmailToken = () => Boolean(cachedToken());

/** Must be called directly from a click (opens a Google popup when the 1-hour token has expired). */
export async function ensureGmailToken() {
  if (cachedToken()) return cachedToken();
  const p = googleProvider();
  const result = auth.currentUser ? await reauthenticateWithPopup(auth.currentUser, p) : await signInWithPopup(auth, p);
  rememberToken(result);
  if (!cachedToken()) throw new Error('Gmail permission was not given');
  return cachedToken();
}

async function gmailSend(raw, threadId) {
  const token = cachedToken();
  if (!token) throw new Error('Gmail sign-in expired. Press "Send email" to sign in again.');
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: base64url(utf8b64(raw)), ...(threadId ? { threadId } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) sessionStorage.removeItem(KEY);
    throw new Error(data.error?.message || `Gmail error ${res.status}`);
  }
  return data; // { id, threadId }
}

function fromHeader(s) {
  const email = auth.currentUser?.email || '';
  const name = (s.company_name || '').replace(/["\r\n]/g, '');
  return name ? `${/^[\x20-\x7e]*$/.test(name) ? `"${name}"` : encodeHeader(name)} <${email}>` : email;
}

export async function sendBillEmail(billId) {
  const s = await db.getSettings();
  const bill = await db.getBill(billId);
  const fail = async (msg) => {
    await db.updateBill(billId, { email_status: 'failed', email_error: msg });
    await db.logEmail({ kind: 'bill', ref: bill.bill_no, to: bill.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!bill.vendor_email) return fail('Vendor has no email address');
  const vars = { company_name: s.company_name, vendor_name: bill.vendor_name, bill_no: bill.bill_no, bill_date: bill.bill_date, due_date: bill.due_date || '', total: money(bill.total), currency: s.currency };
  const subject = bill.email_subject || fillTemplate(s.bill_email_subject, vars);
  const from = auth.currentUser?.email;
  const messageId = newMessageId(from, `bill-${bill.bill_no}`);
  const cc = s.cc_self && s.company_email && s.company_email.toLowerCase() !== String(from).toLowerCase() ? s.company_email : '';
  // A re-send goes into the same thread as the first one.
  const raw = buildMime({
    from: fromHeader(s), to: bill.vendor_email, cc, subject, text: fillTemplate(s.bill_email_body, vars), messageId,
    inReplyTo: bill.message_id, references: bill.message_id ? [bill.message_id] : [],
    attachments: [{ filename: `${bill.bill_no}.pdf`, base64: pdfBase64(billPdf(bill, s)), contentType: 'application/pdf' }],
  });
  let sent;
  try {
    sent = await gmailSend(raw, bill.gmail_thread_id);
  } catch (e) {
    return fail(e.message);
  }
  await db.updateBill(billId, {
    email_status: 'sent', email_error: '', emailed_at: Date.now(), email_subject: subject,
    message_id: bill.message_id || messageId, gmail_thread_id: bill.gmail_thread_id || sent.threadId,
  });
  await db.logEmail({ kind: 'bill', ref: bill.bill_no, to: bill.vendor_email, cc, subject, message_id: messageId, status: 'sent' });
  return { ok: true };
}

export async function sendPaymentEmail(paymentId, billId) {
  const s = await db.getSettings();
  const bill = await db.getBill(billId);
  const payment = bill.payments.find((p) => p.id === paymentId);
  const fail = async (msg) => {
    await db.updatePayment(paymentId, { email_status: 'failed', email_error: msg });
    await db.logEmail({ kind: 'payment', ref: payment.receipt_no, to: bill.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!bill.vendor_email) return fail('Vendor has no email address');
  const vars = {
    company_name: s.company_name, vendor_name: bill.vendor_name, bill_no: bill.bill_no, bill_date: bill.bill_date,
    receipt_no: payment.receipt_no, payment_date: payment.payment_date, amount: money(payment.amount),
    total: money(bill.total), paid: money(bill.paid), balance: money(r2(bill.total - bill.paid)), method: payment.method || '', currency: s.currency,
  };
  const base = bill.email_subject || fillTemplate(s.bill_email_subject, vars);
  const subject = /^re:/i.test(base) ? base : `Re: ${base}`;
  const refs = [bill.message_id, ...bill.payments.filter((p) => p.id !== paymentId && p.message_id).map((p) => p.message_id)].filter(Boolean);
  const from = auth.currentUser?.email;
  const messageId = newMessageId(from, `rcpt-${payment.receipt_no}`);
  // Payment confirmation goes to the vendor AND to us.
  const cc = s.company_email && s.company_email.toLowerCase() !== String(from).toLowerCase() ? s.company_email : '';
  const raw = buildMime({
    from: fromHeader(s), to: bill.vendor_email, cc, subject, text: fillTemplate(s.payment_email_body, vars), messageId,
    inReplyTo: refs[refs.length - 1], references: refs,
    attachments: [{ filename: `${payment.receipt_no}.pdf`, base64: pdfBase64(receiptPdf(payment, bill, s)), contentType: 'application/pdf' }],
  });
  try {
    await gmailSend(raw, bill.gmail_thread_id);
  } catch (e) {
    return fail(e.message);
  }
  await db.updatePayment(paymentId, { email_status: 'sent', email_error: '', emailed_at: Date.now(), message_id: messageId });
  await db.logEmail({ kind: 'payment', ref: payment.receipt_no, to: bill.vendor_email, cc, subject, message_id: messageId, in_reply_to: refs[refs.length - 1] || '', status: 'sent' });
  return { ok: true };
}
