const { test } = require('node:test');
const assert = require('node:assert');
const { createContext } = require('./gas-mock.cjs');
const header = (raw, name) => (raw.match(new RegExp(`^${name}: (.*)$`, 'mi')) || [])[1];

test('full flow on the Google Sheet backend', () => {
  const { call, sentMail, spreadsheet } = createContext();
  const ok = (r) => { assert.ok(r.ok, r.error); return r.data; };

  ok(call('saveSettings', { company_name: 'Acme Traders', company_email: 'accounts@acme.test' }));
  const v = ok(call('saveVendor', { name: 'Ali Store', email: 'ali@vendor.test', opening_balance: 1000 }));

  const r1 = ok(call('createBill', { vendor_id: v.id, bill_date: '2026-12-01', send_email: true, items: [{ item_name: 'Rice', qty: 2, rate: 3000 }, { item_name: 'Sugar', qty: 10, rate: 150.5 }] }));
  assert.equal(r1.bill.bill_no, 'INV-00001');
  assert.equal(r1.bill.total, 7505);
  assert.equal(r1.bill.items.length, 2);
  assert.ok(r1.email.ok, JSON.stringify(r1.email));
  const r2 = ok(call('createBill', { vendor_id: v.id, bill_date: '2026-12-02', items: [{ item_name: 'Oil', qty: 1, rate: 500 }] }));
  assert.equal(r2.bill.bill_no, 'INV-00002');
  assert.equal(r2.email, null);

  assert.equal(ok(call('listBills', { status: 'receivable' })).length, 2);
  assert.equal(call('createPayment', { bill_id: r1.bill.id, amount: 99999 }).ok, false);

  const p1 = ok(call('createPayment', { bill_id: r1.bill.id, amount: 5000, payment_date: '2026-12-03', send_email: true }));
  assert.equal(p1.payment.receipt_no, 'RCPT-00001');
  assert.ok(p1.email.ok, JSON.stringify(p1.email));
  const p2 = ok(call('createPayment', { bill_id: r1.bill.id, amount: 2505, payment_date: '2026-12-04', method: 'Bank Transfer', send_email: true }));
  assert.ok(p2.email.ok);
  assert.equal(ok(call('getBill', { id: r1.bill.id })).status, 'paid');

  // emails: same thread, proper reply headers
  assert.equal(sentMail.length, 3);
  const [bm, m1, m2] = sentMail;
  assert.equal(header(bm.raw, 'Subject'), 'Bill INV-00001 from Acme Traders');
  assert.equal(header(bm.raw, 'To'), 'ali@vendor.test');
  assert.equal(header(bm.raw, 'Cc'), 'accounts@acme.test');
  assert.equal(header(bm.raw, 'From'), '"Acme Traders" <owner@gmail.test>');
  assert.match(bm.raw, /filename="INV-00001\.pdf"/);
  assert.equal(bm.threadId, undefined);
  assert.equal(header(m1.raw, 'Subject'), 'Re: Bill INV-00001 from Acme Traders');
  assert.equal(m1.threadId, 'thread-msg1');
  assert.equal(header(m1.raw, 'In-Reply-To'), bm.messageId);
  assert.equal(header(m1.raw, 'References'), bm.messageId);
  assert.equal(header(m1.raw, 'Cc'), 'accounts@acme.test');
  assert.match(m1.raw, /filename="RCPT-00001\.pdf"/);
  assert.equal(m2.threadId, 'thread-msg1');
  assert.equal(header(m2.raw, 'In-Reply-To'), m1.messageId);
  assert.equal(header(m2.raw, 'References'), `${bm.messageId} ${m1.messageId}`);

  // ledger + dashboard
  const l = ok(call('ledger', { vendor_id: v.id }));
  assert.deepEqual(l.rows.map((x) => x.balance), [1000, 8505, 9005, 4005, 1500]);
  const lf = ok(call('ledger', { vendor_id: v.id, from: '2026-12-03' }));
  assert.equal(lf.rows[0].balance, 9005);
  assert.equal(lf.closing_balance, 1500);
  const d = ok(call('dashboard'));
  assert.equal(d.total_receivable, 1500);
  assert.equal(d.open_bills, 1);
  assert.ok(ok(call('ledgerPdf', { vendor_id: v.id })).base64.length > 100);
  assert.ok(ok(call('ledgerXlsx', { vendor_id: v.id })).filename.endsWith('.xlsx'));

  // delete payment restores balance; bill with payments cannot be deleted
  assert.equal(call('deleteBill', { id: r1.bill.id }).ok, false);
  ok(call('deletePayment', { id: p2.payment.id }));
  assert.equal(ok(call('getBill', { id: r1.bill.id })).balance, 2505);
  ok(call('deleteBill', { id: r2.bill.id }));
  assert.equal(ok(call('listBills', {})).length, 1);

  // sheets are readable for the user
  const names = spreadsheet.sheets.map((s) => s.name);
  assert.deepEqual(names, ['Vendors', 'Bills', 'BillItems', 'Payments', 'Settings', 'EmailLog']);
});

test('vendor without email: bill saved, email marked failed', () => {
  const { call } = createContext();
  const v = JSON.parse(JSON.stringify(call('saveVendor', { name: 'No Mail' }).data));
  const r = call('createBill', { vendor_id: v.id, send_email: true, items: [{ item_name: 'X', qty: 1, rate: 10 }] }).data;
  assert.equal(r.email.ok, false);
  assert.equal(r.bill.email_status, 'failed');
});
