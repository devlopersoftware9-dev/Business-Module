# Business Module

Vendor billing, receivables, payments and ledger system. Runs on **Firebase's free Spark plan** (Hosting + Firestore + Google sign-in). Works in the browser on desktop and on any phone (installable as an app / PWA).

## Features
- **Bills**: automatic bill number (prefix + counter, set in Settings), bill date, due date, vendor select, any number of items (name, qty, rate), discount and tax.
- **PDF bill emailed to the vendor** automatically from your own Gmail, with a copy to the company email.
- **Receivable window**: every unpaid / partly paid bill, with balance.
- **Receive payment** against a bill (partial payments allowed). A receipt email (with PDF) goes to the vendor and to the company email **as a reply in the same email thread** as the bill email (`In-Reply-To` / `References` headers, `Re:` subject, same Gmail thread).
- **Vendor ledger**: opening balance, bills = debit, payments = credit, running balance, date filter, **export to Excel and PDF**.
- **Dashboard**: total receivable, receivable per vendor, overdue, this month's billing and collection.
- **Settings inside the app**: company info and logo, currency, numbering, tax, due days, email templates, who can use the system.

## How it works (free plan)
- No paid server. The browser talks to Firestore (data). Emails go through a small **Google Apps Script** "mailer" (`mailer/` folder) that runs as your Gmail account for free, so sending is automatic with no permission popups.
- Payment emails are sent into the same Gmail thread as the bill email (Gmail `threadId` + `In-Reply-To` / `References` headers + `Re:` subject).
- The first Google account that signs in becomes the owner. Only emails listed in Settings → Users can open the data (enforced by `firestore.rules`).

### Free plan limits (Firestore Spark)
50,000 reads and 20,000 writes per day, 1 GiB stored. Hosting: 10 GB storage, 360 MB/day transfer. Gmail sends up to about 500 emails a day from a normal account. Enough for a small business with hundreds of bills a month.

## One-time setup
1. **Firebase project**: go to https://console.firebase.google.com → *Add project* (stay on the free Spark plan).
2. **Firestore**: *Build → Firestore Database → Create database* (production mode, nearest region).
3. **Google sign-in**: *Build → Authentication → Get started → Sign-in method → Google → Enable*.
4. **Email sender**: open https://script.new (signed in with the Gmail that should send bills). Replace the code with `mailer/Code.gs`; in *Project Settings* tick "Show appsscript.json" and replace it with `mailer/appsscript.json`. Change `KEY` to a long random text. Run `authorize` once and allow. Then *Deploy → New deployment → Web app*, Execute as **Me**, access **Anyone** → copy the `/exec` URL.
5. In the app: **Settings → Email**: paste the URL and the same key, press *Test email sender*, then *Save settings*.
6. **Deploy** (do this before step 5) from a computer with Node.js 20+:
   ```bash
   npm install
   npx firebase login
   # put your project id in .firebaserc ("YOUR-FIREBASE-PROJECT-ID")
   npm run deploy
   ```
   Open `https://<project-id>.web.app`, sign in with Google, fill **Settings** first.
7. **Phones**: open the same link and choose *Add to Home screen* / *Install app*.

## Development
```bash
npm install
npm run build:vendor   # only after updating firebase/jspdf/exceljs versions
npm run serve          # local emulators at http://127.0.0.1:5000 (test login form shown)
npm test               # unit tests (totals, ledger, email headers)
npm run test:e2e       # full flow in a browser against Firebase emulators (needs Java + Playwright)
```
