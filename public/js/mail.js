// Email goes through a small free Google Apps Script "mailer" that runs as the owner's
// Gmail account (see /mailer). No server, no hourly permission popup.
// Payment emails are sent as a reply in the SAME Gmail thread as the bill email.
import * as db from './db.js';
import { buildMime, base64url, utf8b64, encodeHeader, fillTemplate, newMessageId, money, r2 } from './logic.js';
import { billPdf, receiptPdf, pdfBase64 } from './pdf.js';

async function callMailer(s, payload) {
  if (!s.mailer_url || !s.mailer_key) throw new Error('Email is not set up yet (Settings > Email)');
  let res;
  try {
    // text/plain avoids a CORS preflight; Apps Script answers with JSON.
    res = await fetch(s.mailer_url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: s.mailer_key, ...payload }) });
  } catch (e) {
    throw new Error('Could not reach the email sender: ' + e.message);
  }
  const data = await res.json().catch(() => ({ ok: false, error: `Email sender error ${res.status}` }));
  if (!data.ok) throw new Error(data.error || 'Email failed');
  return data;
}

export const testMailer = (s) => callMailer(s, { action: 'ping' });

async function gmailSend(s, raw, threadId) {
  return callMailer(s, { action: 'send', raw: base64url(utf8b64(raw)), threadId: threadId || undefined }); // { id, threadId, messageId }
}

function fromHeader(s) {
  const email = s.mailer_email;
  if (!email) return '';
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
  const from = s.mailer_email || '';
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
    sent = await gmailSend(s, raw, bill.gmail_thread_id);
  } catch (e) {
    return fail(e.message);
  }
  await db.updateBill(billId, {
    email_status: 'sent', email_error: '', emailed_at: Date.now(), email_subject: subject,
    message_id: bill.message_id || sent.messageId || messageId, gmail_thread_id: bill.gmail_thread_id || sent.threadId,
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
  const from = s.mailer_email || '';
  const messageId = newMessageId(from, `rcpt-${payment.receipt_no}`);
  // Payment confirmation goes to the vendor AND to us.
  const cc = s.company_email && s.company_email.toLowerCase() !== String(from).toLowerCase() ? s.company_email : '';
  const raw = buildMime({
    from: fromHeader(s), to: bill.vendor_email, cc, subject, text: fillTemplate(s.payment_email_body, vars), messageId,
    inReplyTo: refs[refs.length - 1], references: refs,
    attachments: [{ filename: `${payment.receipt_no}.pdf`, base64: pdfBase64(receiptPdf(payment, bill, s)), contentType: 'application/pdf' }],
  });
  let sent;
  try {
    sent = await gmailSend(s, raw, bill.gmail_thread_id);
  } catch (e) {
    return fail(e.message);
  }
  await db.updatePayment(paymentId, { email_status: 'sent', email_error: '', emailed_at: Date.now(), message_id: sent.messageId || messageId });
  await db.logEmail({ kind: 'payment', ref: payment.receipt_no, to: bill.vendor_email, cc, subject, message_id: messageId, in_reply_to: refs[refs.length - 1] || '', status: 'sent' });
  return { ok: true };
}
