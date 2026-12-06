import { test } from 'node:test';
import assert from 'node:assert';
import { computeBill, billStatus, buildLedger, buildMime, fillTemplate, formatNumber } from '../public/js/logic.js';

test('bill totals', () => {
  const b = computeBill({ items: [{ item_name: 'Rice', qty: 2, rate: 3000 }, { item_name: 'Sugar', qty: 10, rate: 150.5 }], discount: 5, tax_percent: 10 });
  assert.equal(b.subtotal, 7505);
  assert.equal(b.tax_amount, 750);
  assert.equal(b.total, 8250);
  assert.throws(() => computeBill({ items: [] }), /at least one item/);
  assert.throws(() => computeBill({ items: [{ item_name: '', qty: 1, rate: 1 }] }), /name is required/);
});

test('status and numbering', () => {
  assert.equal(billStatus(100, 0), 'unpaid');
  assert.equal(billStatus(100, 40), 'partial');
  assert.equal(billStatus(100, 100), 'paid');
  assert.equal(formatNumber('INV-', 7, 5), 'INV-00007');
  assert.equal(fillTemplate('Bill {bill_no} {x}', { bill_no: 'A1' }), 'Bill A1 {x}');
});

test('ledger with opening balance and date filter', () => {
  const v = { name: 'Ali', opening_balance: 1000 };
  const bills = [{ id: 'b1', bill_no: 'INV-1', bill_date: '2026-12-01', total: 7505 }, { id: 'b2', bill_no: 'INV-2', bill_date: '2026-12-02', total: 500 }];
  const pays = [{ id: 'p1', receipt_no: 'R1', bill_id: 'b1', bill_no: 'INV-1', payment_date: '2026-12-03', amount: 5000, method: 'Cash' }];
  const l = buildLedger(v, bills, pays);
  assert.deepEqual(l.rows.map((r) => r.balance), [1000, 8505, 9005, 4005]);
  assert.equal(l.closing_balance, 4005);
  const f = buildLedger(v, bills, pays, { from: '2026-12-02' });
  assert.equal(f.rows[0].description, 'Balance brought forward');
  assert.equal(f.rows[0].balance, 8505);
  assert.equal(f.closing_balance, 4005);
});

test('reply MIME has threading headers', () => {
  const raw = buildMime({ from: 'a@x.com', to: 'v@y.com', subject: 'Re: Bill 1', text: 'Hi ✓', messageId: '<2@x.com>', inReplyTo: '<1@x.com>', references: ['<1@x.com>'], attachments: [{ filename: 'r.pdf', base64: 'QUJD' }] });
  assert.match(raw, /\r\nIn-Reply-To: <1@x\.com>\r\n/);
  assert.match(raw, /\r\nReferences: <1@x\.com>\r\n/);
  assert.match(raw, /filename="r\.pdf"/);
});
