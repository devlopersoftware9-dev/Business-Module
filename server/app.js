const path = require('node:path');
const express = require('express');
const { db, getSettings, setSettings, previewNextNumber } = require('./db');
const auth = require('./auth');
const svc = require('./services');
const pdf = require('./pdf');
const { ledgerXlsx } = require('./excel');
const mailer = require('./mailer');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const api = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const id = (req) => Number(req.params.id);

// ----- public auth endpoints -----
api.get('/auth/status', (req, res) => res.json({ needs_setup: !auth.hasUsers(), company_name: getSettings().company_name }));
api.post('/auth/setup', (req, res) => {
  if (auth.hasUsers()) return res.status(400).json({ error: 'Already set up' });
  auth.createUser(req.body.username, req.body.password);
  if (req.body.company_name) setSettings({ company_name: req.body.company_name });
  res.json(auth.login(req.body.username, req.body.password));
});
api.post('/auth/login', (req, res) => {
  const r = auth.login(req.body.username, req.body.password);
  if (!r) return res.status(401).json({ error: 'Wrong username or password' });
  res.json(r);
});

api.use(auth.requireAuth);
api.post('/auth/logout', (req, res) => {
  auth.logout(req.user.token);
  res.json({ ok: true });
});
api.post('/auth/password', (req, res) => {
  auth.changePassword(req.user.id, req.body.old_password, req.body.new_password);
  res.json({ ok: true });
});

// ----- settings -----
const SECRET = ['smtp_pass'];
api.get('/settings', (req, res) => {
  const s = getSettings();
  for (const k of SECRET) s[k] = s[k] ? '********' : '';
  res.json(s);
});
api.put('/settings', (req, res) => {
  const body = { ...req.body };
  for (const k of SECRET) if (body[k] === '********') delete body[k];
  setSettings(body);
  res.json({ ok: true });
});
api.post('/settings/test-email', wrap(async (req, res) => res.json(await mailer.sendTestEmail(req.body.to || getSettings().company_email))));

// ----- dashboard -----
api.get('/dashboard', (req, res) => res.json(svc.dashboard()));

// ----- vendors -----
api.get('/vendors', (req, res) => {
  const rows = db
    .prepare(
      `SELECT v.*, ROUND(v.opening_balance + COALESCE((SELECT SUM(total) FROM bills WHERE vendor_id=v.id),0)
         - COALESCE((SELECT SUM(amount) FROM payments WHERE vendor_id=v.id),0), 2) AS balance
       FROM vendors v ORDER BY v.name`
    )
    .all();
  res.json(rows);
});
api.get('/vendors/:id', (req, res) => res.json(svc.getVendor(id(req))));
api.post('/vendors', (req, res) => res.json(svc.saveVendor(req.body)));
api.put('/vendors/:id', (req, res) => res.json(svc.saveVendor(req.body, id(req))));
api.delete('/vendors/:id', (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS c FROM bills WHERE vendor_id = ?').get(id(req)).c;
  if (used) return res.status(400).json({ error: 'Vendor has bills. Mark it inactive instead.' });
  db.prepare('DELETE FROM vendors WHERE id = ?').run(id(req));
  res.json({ ok: true });
});

// ----- bills -----
api.get('/bills', (req, res) => res.json(svc.listBills(req.query)));
api.get('/bills/next-number', (req, res) => {
  const s = getSettings();
  res.json({ bill_no: previewNextNumber('bill'), default_tax_percent: Number(s.default_tax_percent) || 0, default_due_days: Number(s.default_due_days) || 0 });
});
api.get('/bills/:id', (req, res) => res.json(svc.getBill(id(req))));
api.post(
  '/bills',
  wrap(async (req, res) => {
    const bill = svc.createBill(req.body);
    const send = req.body.send_email ?? getSettings().auto_email_bill === '1';
    const email = send ? await mailer.sendBillEmail(bill.id) : null;
    res.json({ bill: svc.getBill(bill.id), email });
  })
);
api.delete('/bills/:id', (req, res) => {
  svc.deleteBill(id(req));
  res.json({ ok: true });
});
api.post('/bills/:id/email', wrap(async (req, res) => res.json(await mailer.sendBillEmail(id(req)))));
api.get(
  '/bills/:id/pdf',
  wrap(async (req, res) => {
    const bill = svc.getBill(id(req));
    res.type('application/pdf');
    res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${bill.bill_no}.pdf"`);
    res.send(await pdf.billPdf(bill));
  })
);

// ----- payments -----
api.get('/payments', (req, res) => res.json(svc.listPayments(req.query)));
api.post(
  '/payments',
  wrap(async (req, res) => {
    const p = svc.createPayment(req.body);
    const send = req.body.send_email ?? getSettings().auto_email_payment === '1';
    const email = send ? await mailer.sendPaymentEmail(p.id) : null;
    res.json({ payment: svc.getPayment(p.id), email });
  })
);
api.delete('/payments/:id', (req, res) => {
  svc.deletePayment(id(req));
  res.json({ ok: true });
});
api.post('/payments/:id/email', wrap(async (req, res) => res.json(await mailer.sendPaymentEmail(id(req)))));
api.get(
  '/payments/:id/pdf',
  wrap(async (req, res) => {
    const p = svc.getPayment(id(req));
    res.type('application/pdf');
    res.set('Content-Disposition', `inline; filename="${p.receipt_no}.pdf"`);
    res.send(await pdf.receiptPdf(p, svc.getBill(p.bill_id)));
  })
);

// ----- ledger -----
api.get('/ledger/:id', (req, res) => res.json(svc.vendorLedger(id(req), req.query)));
const safeName = (s) => String(s).replace(/[^\w.-]+/g, '_');
api.get(
  '/ledger/:id/pdf',
  wrap(async (req, res) => {
    const l = svc.vendorLedger(id(req), req.query);
    res.type('application/pdf');
    res.set('Content-Disposition', `attachment; filename="Ledger_${safeName(l.vendor.name)}.pdf"`);
    res.send(await pdf.ledgerPdf(l));
  })
);
api.get(
  '/ledger/:id/xlsx',
  wrap(async (req, res) => {
    const l = svc.vendorLedger(id(req), req.query);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="Ledger_${safeName(l.vendor.name)}.xlsx"`);
    res.send(Buffer.from(await ledgerXlsx(l)));
  })
);

// ----- email log -----
api.get('/email-log', (req, res) => res.json(db.prepare('SELECT * FROM email_log ORDER BY id DESC LIMIT 200').all()));

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Server error' });
});
// SPA fallback
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

module.exports = app;
