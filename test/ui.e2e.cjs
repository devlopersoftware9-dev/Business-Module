// Browser test of apps-script/Index.html against the real Code.gs (mocked Google services).
// google.script.run is replaced with a small shim that calls a local server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const { createContext } = require('./gas-mock.cjs');

const SHOTS = process.env.SHOTS_DIR || '/tmp/gas-shots';
fs.mkdirSync(SHOTS, { recursive: true });
const gas = createContext();
const shim = `<script>
window.google = { script: { get run() {
  let ok = () => {}, fail = () => {};
  const runner = {
    withSuccessHandler(f) { ok = f; return runner; },
    withFailureHandler(f) { fail = f; return runner; },
    api(action, payload) { fetch('/api', { method: 'POST', body: JSON.stringify({ action, payload }) }).then((r) => r.text()).then(ok, fail); },
  };
  return runner;
} } };
</script>`;
const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8').replace('<body>', '<body>' + shim);

const server = http.createServer((req, res) => {
  if (req.url === '/api') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { action, payload } = JSON.parse(body);
      res.end(gas.ctx.api(action, payload));
    });
    return;
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (opts = { viewport: { width: 1280, height: 850 } }) => {
    const ctx = await browser.newContext({ ...opts, acceptDownloads: true });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    return p;
  };
  const page = await newPage();
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#setForm');
  await page.fill('input[name=company_name]', 'Acme Traders');
  await page.fill('input[name=company_email]', 'accounts@acme.test');
  await page.click('#setForm button.primary');
  await page.waitForSelector('.brand:has-text("Acme Traders")');

  await page.goto(BASE + '#/vendors');
  await page.click('#addV');
  await page.fill('#vForm input[name=name]', 'Ali Store');
  await page.fill('#vForm input[name=email]', 'ali@vendor.test');
  await page.fill('#vForm input[name=opening_balance]', '1000');
  await page.click('#vForm button.primary');
  await page.waitForSelector('td:has-text("Ali Store")');

  await page.goto(BASE + '#/bills/new');
  await page.waitForSelector('#billForm');
  await page.selectOption('select[name=vendor_id]', { label: 'Ali Store' });
  await page.fill('input[name=bill_date]', '2026-12-01');
  await page.fill('.i-name', 'Rice 25kg'); await page.fill('.i-qty', '2'); await page.fill('.i-rate', '3000');
  await page.click('#addItem');
  await page.locator('.i-name').nth(1).fill('Sugar'); await page.locator('.i-qty').nth(1).fill('10'); await page.locator('.i-rate').nth(1).fill('150.5');
  assert.equal(await page.textContent('#tTotal'), '7,505.00');
  await page.click('#saveBill');
  await page.waitForSelector('h1:has-text("Bill INV-00001")');
  const billUrl = page.url();
  assert.equal(gas.sentMail.length, 1);

  await page.click('#receive');
  await page.fill('#payForm input[name=amount]', '5000');
  await page.click('#payForm button.primary');
  await page.waitForSelector('td:has-text("RCPT-00001")');
  assert.equal(gas.sentMail.length, 2);
  assert.equal(gas.sentMail[1].threadId, 'thread-msg1');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#pdf')]);
  assert.equal(dl.suggestedFilename(), 'INV-00001.pdf');

  await page.goto(BASE + '#/ledger?vendor=' + JSON.parse(gas.ctx.api('listVendors', '{}')).data[0].id);
  await page.waitForSelector('#xlsx');
  assert.match(await page.textContent('#ledgerOut'), /3,505\.00/);
  const [x] = await Promise.all([page.waitForEvent('download'), page.click('#xlsx')]);
  assert.equal(x.suggestedFilename(), 'Ledger_Ali_Store.xlsx');
  await page.screenshot({ path: `${SHOTS}/ledger-desktop.png`, fullPage: true });

  await page.goto(BASE + '#/dashboard');
  await page.waitForSelector('h1:has-text("Dashboard")');
  await page.waitForTimeout(300);
  assert.match(await page.textContent('.stat.primary'), /3,505\.00/);
  await page.screenshot({ path: `${SHOTS}/dashboard-desktop.png` });

  const m = await newPage(devices['iPhone 13']);
  await m.goto(BASE + '#/bills/new');
  await m.waitForSelector('#billForm');
  await m.screenshot({ path: `${SHOTS}/newbill-mobile.png` });
  await m.goto(BASE + '#/receivable');
  await m.waitForSelector('h1:has-text("Receivable")');
  await m.waitForTimeout(400);
  await m.screenshot({ path: `${SHOTS}/receivable-mobile.png` });

  // real-looking PDF: render the bill HTML that Google converts to PDF
  const bill = JSON.parse(gas.ctx.api('getBill', JSON.stringify({ id: billUrl.split('/').pop() }))).data;
  const pdfHtml = gas.ctx.billHtml_(bill, gas.ctx.getSettings_());
  const pp = await browser.newPage();
  await pp.setContent(pdfHtml);
  await pp.pdf({ path: `${SHOTS}/bill-preview.pdf`, format: 'A4' });

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('UI E2E PASSED', SHOTS);
})().catch((e) => { console.error(e); process.exit(1); });
