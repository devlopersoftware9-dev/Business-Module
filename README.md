# Business Module

Vendor billing, receivables, payments and ledger system. Works in the browser on desktop and on mobile (installable as an app / PWA).

## Features
- **Bills**: automatic bill number (prefix + counter, set in Settings), bill date, due date, vendor select, any number of items (name, qty, rate), discount and tax.
- **PDF bill emailed to the vendor** automatically on save (with a copy to the company email).
- **Receivable window**: every unpaid / partly paid bill, with balance.
- **Receive payment** against a bill (partial payments allowed). A receipt email (with PDF) goes to the vendor and to the company email **as a reply in the same email thread** as the original bill email (`In-Reply-To` / `References` headers + `Re:` subject), so the whole history of a bill sits in one email conversation.
- **Vendor ledger** (opening balance, bills = debit, payments = credit, running balance), date filter, **export to Excel and PDF**.
- **Dashboard**: total receivable, receivable per vendor, overdue, this month's billing and collection.
- **Settings inside the app**: company info and logo, currency, numbering, tax, due days, SMTP, email templates, auto-email on/off, password.

## Run
Requires **Node.js 22.13 or newer** (uses the built-in SQLite, nothing to compile).

```bash
npm install
npm start            # http://localhost:3000
```
First visit asks you to create the admin login. Data is stored in `data/business.db` (set `DATA_DIR` or `PORT` env vars to change). Back up the `data/` folder.

### Email setup
Settings → Email (SMTP). For Gmail: host `smtp.gmail.com`, port `587`, SSL off, user = your Gmail, password = a Google **App Password**. Use "Send test email" to check.

### Mobile
Open the site on the phone (it must be served over HTTPS for "Add to Home screen" / install to work), then choose *Install app* / *Add to Home screen*.

## Deploy online (use from any phone, anywhere)
Recommended: **Render**, paid Starter instance + 1 GB disk (about $7.25/month).
1. Create an account at render.com and connect this GitHub repo.
2. New → Blueprint → pick this repo. It reads `render.yaml` (web service + disk at `/var/data`).
3. Open the `https://….onrender.com` link, create the admin login, then fill Settings → Email (SMTP).
4. On each phone open that link and choose *Add to Home screen* / *Install app*.

Why paid: free hosting plans on Render block SMTP email and have no persistent disk. Railway's Hobby plan also blocks SMTP.

## Test
```bash
npm test
```
Runs the full flow against a local fake SMTP server and checks bill numbers, balances, ledger, exports and that payment emails thread under the bill email.
