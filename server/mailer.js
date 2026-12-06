// Email sending. Payment emails are sent as replies in the SAME thread as the
// original bill email (In-Reply-To / References + "Re: <same subject>").
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { db, getSettings } = require('./db');
const { getBill, getPayment, r2 } = require('./services');
const { billPdf, receiptPdf, fmt } = require('./pdf');

function fill(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

function smtpReady(s) {
  return Boolean(s.smtp_host && (s.from_email || s.smtp_user));
}

function transport(s) {
  if (process.env.MAIL_TRANSPORT === 'json') return nodemailer.createTransport({ jsonTransport: true });
  return nodemailer.createTransport({
    host: s.smtp_host,
    port: parseInt(s.smtp_port || '587', 10),
    secure: s.smtp_secure === '1',
    auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass } : undefined,
  });
}

function newMessageId(s, tag) {
  const from = s.from_email || s.smtp_user || 'localhost';
  const domain = from.includes('@') ? from.split('@')[1] : 'localhost';
  return `<${tag}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}@${domain}>`;
}

function fromHeader(s) {
  const email = s.from_email || s.smtp_user;
  const name = s.from_name || s.company_name;
  return name ? { name, address: email } : email;
}

function logEmail(entry) {
  db.prepare(
    'INSERT INTO email_log (kind, ref_id, to_addr, cc_addr, subject, message_id, in_reply_to, status, error) VALUES (?,?,?,?,?,?,?,?,?)'
  ).run(entry.kind, entry.ref_id, entry.to || '', entry.cc || '', entry.subject || '', entry.message_id || '', entry.in_reply_to || '', entry.status, entry.error || '');
}

async function sendBillEmail(billId) {
  const s = getSettings();
  const bill = getBill(billId);
  const fail = (msg) => {
    db.prepare("UPDATE bills SET email_status='failed', email_error=? WHERE id=?").run(msg, billId);
    logEmail({ kind: 'bill', ref_id: billId, to: bill.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!bill.vendor_email) return fail('Vendor has no email address');
  if (!smtpReady(s)) return fail('SMTP is not configured (Settings > Email)');

  const vars = {
    company_name: s.company_name,
    vendor_name: bill.vendor_name,
    bill_no: bill.bill_no,
    bill_date: bill.bill_date,
    due_date: bill.due_date || '',
    total: fmt(bill.total),
    currency: s.currency,
  };
  // Re-sending keeps the original subject + thread so the mailbox stays tidy.
  const subject = bill.email_subject || fill(s.bill_email_subject, vars);
  const messageId = newMessageId(s, `bill-${bill.bill_no}`);
  const cc = s.send_copy_to_self === '1' && s.company_email ? s.company_email : undefined;
  const mail = {
    from: fromHeader(s),
    to: bill.vendor_email,
    cc,
    subject,
    text: fill(s.bill_email_body, vars),
    messageId,
    attachments: [{ filename: `${bill.bill_no}.pdf`, content: await billPdf(bill), contentType: 'application/pdf' }],
  };
  if (bill.message_id) {
    mail.inReplyTo = bill.message_id;
    mail.references = [bill.message_id];
  }
  try {
    await transport(s).sendMail(mail);
  } catch (e) {
    return fail(e.message);
  }
  // Keep the FIRST message id as thread root; later payment emails reply to it.
  db.prepare(
    "UPDATE bills SET email_status='sent', email_error=NULL, emailed_at=datetime('now'), email_subject=?, message_id=COALESCE(message_id, ?) WHERE id=?"
  ).run(subject, messageId, billId);
  logEmail({ kind: 'bill', ref_id: billId, to: bill.vendor_email, cc, subject, message_id: messageId, in_reply_to: bill.message_id, status: 'sent' });
  return { ok: true, message_id: messageId };
}

async function sendPaymentEmail(paymentId) {
  const s = getSettings();
  const payment = getPayment(paymentId);
  const bill = getBill(payment.bill_id);
  const fail = (msg) => {
    db.prepare("UPDATE payments SET email_status='failed', email_error=? WHERE id=?").run(msg, paymentId);
    logEmail({ kind: 'payment', ref_id: paymentId, to: bill.vendor_email, status: 'failed', error: msg });
    return { ok: false, error: msg };
  };
  if (!bill.vendor_email) return fail('Vendor has no email address');
  if (!smtpReady(s)) return fail('SMTP is not configured (Settings > Email)');

  const vars = {
    company_name: s.company_name,
    vendor_name: bill.vendor_name,
    bill_no: bill.bill_no,
    bill_date: bill.bill_date,
    receipt_no: payment.receipt_no,
    payment_date: payment.payment_date,
    amount: fmt(payment.amount),
    total: fmt(bill.total),
    paid: fmt(bill.paid),
    balance: fmt(r2(bill.total - bill.paid)),
    method: payment.method || '',
    currency: s.currency,
  };
  const baseSubject = bill.email_subject || fill(s.bill_email_subject, vars);
  const subject = /^re:/i.test(baseSubject) ? baseSubject : `Re: ${baseSubject}`;

  // Thread: root = bill email, then every earlier payment email on this bill.
  const refs = [];
  if (bill.message_id) refs.push(bill.message_id);
  for (const p of bill.payments) if (p.id !== payment.id && p.message_id) refs.push(p.message_id);
  const messageId = newMessageId(s, `rcpt-${payment.receipt_no}`);
  // Payment confirmation goes to the vendor AND to ourselves (company email).
  const cc = s.company_email || undefined;
  const mail = {
    from: fromHeader(s),
    to: bill.vendor_email,
    cc,
    subject,
    text: fill(s.payment_email_body, vars),
    messageId,
    attachments: [{ filename: `${payment.receipt_no}.pdf`, content: await receiptPdf(payment, bill), contentType: 'application/pdf' }],
  };
  if (refs.length) {
    mail.inReplyTo = refs[refs.length - 1];
    mail.references = refs;
  }
  try {
    await transport(s).sendMail(mail);
  } catch (e) {
    return fail(e.message);
  }
  db.prepare("UPDATE payments SET email_status='sent', email_error=NULL, emailed_at=datetime('now'), message_id=? WHERE id=?").run(messageId, paymentId);
  logEmail({ kind: 'payment', ref_id: paymentId, to: bill.vendor_email, cc, subject, message_id: messageId, in_reply_to: mail.inReplyTo, status: 'sent' });
  return { ok: true, message_id: messageId, in_reply_to: mail.inReplyTo, references: refs, subject };
}

async function sendTestEmail(to) {
  const s = getSettings();
  if (!smtpReady(s)) return { ok: false, error: 'SMTP is not configured' };
  try {
    await transport(s).sendMail({ from: fromHeader(s), to, subject: `Test email from ${s.company_name}`, text: 'SMTP settings are working.' });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { sendBillEmail, sendPaymentEmail, sendTestEmail, transport };
