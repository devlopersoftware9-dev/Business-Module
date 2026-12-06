# Business Module

Vendor billing, receivables, payments and ledger. **Database = a Google Sheet, emails = your Gmail.** Free, no server, works on computer and mobile.

## Features
- **Bills**: automatic bill number, bill date, due date, vendor select, any number of items (name, qty, rate), discount and tax.
- **PDF bill emailed to the vendor automatically** from your Gmail (copy to the company email).
- **Receivable window**: every unpaid / partly paid bill with its balance.
- **Receive payment** against a bill (partial payments allowed). The receipt email (with PDF) goes to the vendor and to you **as a reply in the same Gmail thread** as the bill email.
- **Vendor ledger** with running balance and date filter, **export to Excel and PDF**.
- **Dashboard**: total receivable, receivable per vendor, overdue, this month's billing and collection.
- **Settings inside the app**: company info and logo, currency, bill/receipt numbering, tax, due days, email texts.
- All data is visible in the Google Sheet tabs: Vendors, Bills, BillItems, Payments, Settings, EmailLog.

## One-time setup (about 5 minutes, on a computer)
1. Open your Google Sheet (any new blank sheet works). Menu **Extensions → Apps Script**.
2. In `Code.gs`, delete everything and paste the contents of [`apps-script/Code.gs`](apps-script/Code.gs).
3. Click **+ (Files) → HTML**, name it `Index`, delete everything and paste [`apps-script/Index.html`](apps-script/Index.html).
4. On the left, **Services (+) → Gmail API → Add**.
5. Press **Save**, then **Deploy → New deployment → ⚙ → Web app**. Execute as: **Me**. Who has access: **Only myself**. Press **Deploy**.
6. Google asks for permission: **Authorize access → your account → Advanced → Go to project (unsafe) → Allow**. (It says "unsafe" only because this is your own private script.)
7. Copy the **Web app URL**. Open it on your computer and phone (logged in to the same Google account) and bookmark it / *Add to Home screen*.

After changing code later: **Deploy → Manage deployments → ✏ → Version: New version → Deploy** (the link stays the same).

## Phone app (installable)
`docs/` is a tiny installable app (PWA) that opens your Web app full screen with its own icon.
Host it free with GitHub Pages: repo **Settings → Pages → Branch: main, folder: /docs → Save** (needs a public repo on the free GitHub plan).
Open `https://devlopersoftware9-dev.github.io/Business-Module/?u=<your Web app link>` once on the phone, then *Install app* / *Add to Home screen*. The link is remembered on that phone.

## Limits (free Google account)
Gmail sends about 500 emails a day; Google Sheets holds 10 million cells. Plenty for a small business.

## Development
`apps-script/src/` holds the page source; `npm run build` makes `apps-script/Index.html`.
```bash
npm test          # runs Code.gs in Node with mocked Google services (bills, payments, ledger, email threading)
npm run test:ui   # browser test of the page against Code.gs (needs Playwright)
```
