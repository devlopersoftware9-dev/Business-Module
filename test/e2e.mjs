// E2E against Firebase emulators (auth + firestore + hosting). Gmail API is intercepted.
// Run: npm run test:e2e
import { createRequire } from 'node:module';
import assert from 'node:assert';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const BASE = 'http://127.0.0.1:5000';
const SHOTS = process.env.SHOTS_DIR || '/tmp/bm-shots';
fs.mkdirSync(SHOTS, { recursive: true });
const sent = [];
const header = (raw, name) => (raw.match(new RegExp(`^${name}: (.*)$`, 'mi')) || [])[1];

const browser = await chromium.launch();
const errors = [];
async function newPage(opts = { viewport: { width: 1280, height: 850 } }) {
  const ctx = await browser.newContext({ ...opts, acceptDownloads: true });
  // Fake Apps Script mailer
  await ctx.route('https://script.google.com/**', async (route) => {
    const body = JSON.parse(route.request().postData());
    if (body.key !== 'test-key') return route.fulfill({ json: { ok: false, error: 'Wrong mailer key' } });
    if (body.action === 'ping') return route.fulfill({ json: { ok: true, email: 'owner@gmail.test' } });
    const raw = Buffer.from(body.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    sent.push({ raw, threadId: body.threadId });
    await route.fulfill({ json: { ok: true, id: 'm' + sent.length, threadId: 'thread-1', messageId: header(raw, 'Message-ID') } });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  return page;
}

const page = await newPage();
await page.goto(BASE);
await page.click('#switchMode');
await page.fill('#authForm input[name=email]', 'owner@test.com');
await page.fill('#authForm input[name=password]', 'secret123');
await page.click('#authForm button');
await page.waitForSelector('#view h1');

// settings
await page.goto(BASE + '/#/settings');
await page.waitForSelector('#setForm');
await page.fill('input[name=company_name]', 'Acme Traders');
await page.fill('input[name=company_email]', 'accounts@acme.test');
await page.fill('input[name=mailer_url]', 'https://script.google.com/macros/s/TEST/exec');
await page.fill('input[name=mailer_key]', 'test-key');
await page.click('#testMail');
await page.waitForSelector('#testOut:has-text("Working")');
assert.equal(await page.inputValue('input[name=mailer_email]'), 'owner@gmail.test');
await page.click('#setForm button.primary');
await page.waitForTimeout(800);

// vendor
await page.goto(BASE + '/#/vendors');
await page.click('#addV');
await page.fill('#vForm input[name=name]', 'Ali Store');
await page.fill('#vForm input[name=email]', 'ali@vendor.test');
await page.fill('#vForm input[name=opening_balance]', '1000');
await page.click('#vForm button.primary');
await page.waitForSelector('text=Ali Store');

// bill
await page.goto(BASE + '/#/bills/new');
await page.waitForSelector('#billForm');
await page.selectOption('select[name=vendor_id]', { label: 'Ali Store' });
await page.fill('input[name=bill_date]', '2026-12-01');
await page.fill('.i-name', 'Rice 25kg'); await page.fill('.i-qty', '2'); await page.fill('.i-rate', '3000');
await page.click('#addItem');
await page.locator('.i-name').nth(1).fill('Sugar'); await page.locator('.i-qty').nth(1).fill('10'); await page.locator('.i-rate').nth(1).fill('150.5');
await page.click('#saveBill');
await page.waitForSelector('h1:has-text("Bill INV-00001")');
assert.equal(sent.length, 1, 'bill email sent');
const billUrl = page.url();

// second bill without email
await page.goto(BASE + '/#/bills/new');
await page.waitForSelector('#billForm');
await page.selectOption('select[name=vendor_id]', { label: 'Ali Store' });
await page.fill('input[name=bill_date]', '2026-12-02');
await page.fill('.i-name', 'Oil'); await page.fill('.i-rate', '500');
await page.uncheck('input[name=send_email]');
await page.click('#saveBill');
await page.waitForSelector('h1:has-text("Bill INV-00002")');
assert.equal(sent.length, 1);

// two payments on bill 1
for (const [amt, date] of [['5000', '2026-12-03'], ['2505', '2026-12-04']]) {
  await page.goto(billUrl);
  await page.waitForSelector('#receive');
  await page.click('#receive');
  await page.fill('#payForm input[name=amount]', amt);
  await page.fill('#payForm input[name=payment_date]', date);
  await page.click('#payForm button.primary');
  await page.waitForSelector('.modal-bg', { state: 'detached' });
  await page.waitForTimeout(500);
}
await page.waitForSelector('h1:has-text("paid")');
assert.equal(sent.length, 3);

// threading checks
const [bm, p1, p2] = sent.map((s) => s.raw);
assert.equal(header(bm, 'Subject'), 'Bill INV-00001 from Acme Traders');
assert.equal(header(bm, 'To'), 'ali@vendor.test');
assert.equal(header(bm, 'From'), '"Acme Traders" <owner@gmail.test>');
assert.equal(header(bm, 'Cc'), 'accounts@acme.test');
assert.match(bm, /filename="INV-00001\.pdf"/);
assert.equal(header(p1, 'Subject'), 'Re: Bill INV-00001 from Acme Traders');
assert.equal(header(p1, 'In-Reply-To'), header(bm, 'Message-ID'));
assert.equal(header(p1, 'References'), header(bm, 'Message-ID'));
assert.equal(header(p1, 'Cc'), 'accounts@acme.test');
assert.equal(header(p2, 'In-Reply-To'), header(p1, 'Message-ID'));
assert.equal(header(p2, 'References'), `${header(bm, 'Message-ID')} ${header(p1, 'Message-ID')}`);
assert.equal(sent[0].threadId, undefined);
assert.equal(sent[1].threadId, 'thread-1');
assert.equal(sent[2].threadId, 'thread-1');
fs.writeFileSync(`${SHOTS}/bill-email.eml`, bm);
fs.writeFileSync(`${SHOTS}/payment-email.eml`, p1);

// ledger + exports
await page.goto(BASE + '/#/ledger');
await page.selectOption('#lVendor', { label: 'Ali Store' });
await page.waitForSelector('#xlsx');
const ledgerText = await page.textContent('#ledgerOut');
assert.match(ledgerText, /1,500\.00/);
const [x] = await Promise.all([page.waitForEvent('download'), page.click('#xlsx')]);
await x.saveAs(`${SHOTS}/ledger.xlsx`);
const [pd] = await Promise.all([page.waitForEvent('download'), page.click('#lpdf')]);
await pd.saveAs(`${SHOTS}/ledger.pdf`);
assert.equal(fs.readFileSync(`${SHOTS}/ledger.xlsx`).subarray(0, 2).toString(), 'PK');
assert.equal(fs.readFileSync(`${SHOTS}/ledger.pdf`).subarray(0, 4).toString(), '%PDF');
await page.screenshot({ path: `${SHOTS}/ledger-desktop.png`, fullPage: true });

await page.goto(billUrl);
await page.waitForSelector('#pdf');
const [bp] = await Promise.all([page.waitForEvent('download'), page.click('#pdf')]);
await bp.saveAs(`${SHOTS}/bill.pdf`);

// dashboard
await page.goto(BASE + '/#/dashboard');
await page.waitForSelector('h1:has-text("Dashboard")');
assert.match(await page.textContent('.stat.primary'), /1,500\.00/);
await page.screenshot({ path: `${SHOTS}/dashboard-desktop.png` });

// mobile
const m = await newPage(devices['iPhone 13']);
await m.goto(BASE);
await m.fill('#authForm input[name=email]', 'owner@test.com');
await m.fill('#authForm input[name=password]', 'secret123');
await m.click('#authForm button');
await m.waitForSelector('#view h1');
await m.goto(BASE + '/#/receivable');
await m.waitForTimeout(1500);
await m.waitForSelector('text=INV-00002');
await m.screenshot({ path: `${SHOTS}/receivable-mobile.png` });

// a second Google account must be denied
const o = await newPage();
await o.goto(BASE);
await o.click('#switchMode');
await o.fill('#authForm input[name=email]', 'stranger@test.com');
await o.fill('#authForm input[name=password]', 'secret123');
await o.click('#authForm button');
await o.waitForSelector('h1:has-text("No access")');

assert.deepEqual(errors, []);
await browser.close();
console.log('E2E PASSED. Output in', SHOTS);
