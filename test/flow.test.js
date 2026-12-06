// End-to-end flow: setup -> vendor -> bill (email) -> payments (threaded reply emails) -> ledger exports.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-'));
const app = require('../server/app');

const mails = [];
let smtp, server, base, token;

async function call(method, url, body) {
  const res = await fetch(base + '/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), ct };
}

before(async () => {
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData(stream, session, cb) {
      simpleParser(stream).then((m) => { mails.push(m); cb(); }, cb);
    },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); smtp.close(); });

test('full billing flow with threaded emails', async () => {
  let r = await call('POST', '/auth/setup', { username: 'admin', password: 'secret123', company_name: 'Acme Traders' });
  assert.equal(r.status, 200);
  token = r.body.token;

  r = await call('PUT', '/settings', {
    smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_secure: '0',
    from_email: 'billing@acme.test', company_email: 'owner@acme.test', currency: 'Rs.',
  });
  // nodemailer would try STARTTLS opportunistically; server disables it, fine.
  assert.equal(r.status, 200);

  r = await call('POST', '/vendors', { name: 'Ali Store', email: 'ali@vendor.test', opening_balance: 1000 });
  const vendor = r.body;

  r = await call('POST', '/bills', {
    vendor_id: vendor.id, bill_date: '2026-12-01', send_email: true,
    items: [ { item_name: 'Rice 25kg', qty: 2, rate: 3000 }, { item_name: 'Sugar', qty: 10, rate: 150.5 } ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const bill = r.body.bill;
  assert.equal(bill.bill_no, 'INV-00001');
  assert.equal(bill.total, 7505);
  assert.ok(r.body.email.ok, JSON.stringify(r.body.email));

  // Second bill gets next number
  r = await call('POST', '/bills', { vendor_id: vendor.id, bill_date: '2026-12-02', send_email: false, items: [{ item_name: 'Oil', qty: 1, rate: 500 }] });
  assert.equal(r.body.bill.bill_no, 'INV-00002');

  // receivable list has both
  r = await call('GET', '/bills?status=receivable');
  assert.equal(r.body.length, 2);

  // over-payment rejected
  r = await call('POST', '/payments', { bill_id: bill.id, amount: 99999 });
  assert.equal(r.status, 400);

  // partial payment -> email in same thread
  r = await call('POST', '/payments', { bill_id: bill.id, amount: 5000, payment_date: '2026-12-03', method: 'Cash', send_email: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.email.ok, JSON.stringify(r.body.email));
  r = await call('POST', '/payments', { bill_id: bill.id, amount: 2505, payment_date: '2026-12-04', method: 'Bank Transfer', send_email: true });
  assert.ok(r.body.email.ok);

  r = await call('GET', '/bills/' + bill.id);
  assert.equal(r.body.status, 'paid');

  // --- email threading checks ---
  assert.equal(mails.length, 3);
  const [billMail, pay1, pay2] = mails;
  assert.equal(billMail.subject, 'Bill INV-00001 from Acme Traders');
  assert.equal(billMail.attachments[0].filename, 'INV-00001.pdf');
  assert.equal(billMail.to.text, 'ali@vendor.test');
  assert.equal(pay1.subject, 'Re: Bill INV-00001 from Acme Traders');
  assert.equal(pay1.inReplyTo, billMail.messageId);
  assert.deepEqual([pay1.references].flat(), [billMail.messageId]);
  assert.equal(pay1.cc.text, 'owner@acme.test');
  assert.equal(pay2.inReplyTo, pay1.messageId);
  assert.deepEqual([pay2.references].flat(), [billMail.messageId, pay1.messageId]);

  // --- ledger ---
  r = await call('GET', `/ledger/${vendor.id}`);
  assert.equal(r.body.closing_balance, 1000 + 7505 + 500 - 7505);
  assert.deepEqual(r.body.rows.map((x) => x.type), ['opening', 'bill', 'bill', 'payment', 'payment']);
  r = await call('GET', `/ledger/${vendor.id}?from=2026-12-03`);
  assert.equal(r.body.rows[0].balance, 1000 + 7505 + 500);
  assert.equal(r.body.closing_balance, 1500);

  r = await call('GET', '/dashboard');
  assert.equal(r.body.total_receivable, 1500);

  r = await call('GET', `/ledger/${vendor.id}/pdf`);
  assert.equal(r.body.subarray(0, 4).toString(), '%PDF');
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'ledger.pdf'), r.body);
  r = await call('GET', `/ledger/${vendor.id}/xlsx`);
  assert.equal(r.body.subarray(0, 2).toString(), 'PK');
  r = await call('GET', `/bills/${bill.id}/pdf`);
  assert.equal(r.body.subarray(0, 4).toString(), '%PDF');
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'bill.pdf'), r.body);
  console.log('artifacts in', process.env.DATA_DIR);

  // auth required
  token = null;
  r = await call('GET', '/dashboard');
  assert.equal(r.status, 401);
});
