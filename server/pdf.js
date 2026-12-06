// PDF generation (bill, payment receipt, vendor ledger) with pdfkit.
const PDFDocument = require('pdfkit');
const { getSettings } = require('./db');

const fmt = (n) =>
  (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function toBuffer(build) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      build(doc);
      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

function logoBuffer(s) {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(s.company_logo || '');
  return m ? Buffer.from(m[2], 'base64') : null;
}

function header(doc, s, title, rightLines) {
  const top = doc.y;
  let x = 40;
  const logo = logoBuffer(s);
  if (logo) {
    try {
      doc.image(logo, 40, top, { fit: [60, 60] });
      x = 110;
    } catch {
      /* ignore bad logo */
    }
  }
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#111').text(s.company_name || '', x, top, { width: 280 });
  doc.font('Helvetica').fontSize(9).fillColor('#444');
  for (const line of [s.company_address, s.company_phone, s.company_email].filter(Boolean)) doc.text(line, x, doc.y, { width: 280 });
  const leftBottom = Math.max(doc.y, top + (logo ? 62 : 0));

  doc.font('Helvetica-Bold').fontSize(20).fillColor('#1f4e79').text(title, 330, top, { width: 225, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor('#111');
  for (const [k, v] of rightLines) doc.text(`${k}: ${v}`, 330, doc.y, { width: 225, align: 'right' });
  doc.y = Math.max(leftBottom, doc.y) + 15;
  doc.moveTo(40, doc.y).lineTo(555, doc.y).strokeColor('#1f4e79').lineWidth(1.5).stroke();
  doc.y += 12;
  doc.x = 40;
}

/** Draw a simple table. cols: [{label, width, align, key|fn}] */
function table(doc, cols, rows, { zebra = true } = {}) {
  const startX = 40;
  const drawHead = () => {
    const y = doc.y;
    doc.rect(startX, y, 515, 20).fill('#1f4e79');
    let x = startX;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#fff');
    for (const c of cols) {
      doc.text(c.label, x + 4, y + 6, { width: c.width - 8, align: c.align || 'left' });
      x += c.width;
    }
    doc.y = y + 20;
  };
  drawHead();
  doc.font('Helvetica').fontSize(9).fillColor('#111');
  rows.forEach((r, i) => {
    const texts = cols.map((c) => String(c.fn ? c.fn(r) : r[c.key] ?? ''));
    const h = Math.max(18, ...texts.map((t, j) => doc.heightOfString(t, { width: cols[j].width - 8 }) + 8));
    if (doc.y + h > doc.page.height - 60) {
      doc.addPage();
      drawHead();
      doc.font('Helvetica').fontSize(9).fillColor('#111');
    }
    const y = doc.y;
    if (zebra && i % 2 === 1) doc.rect(startX, y, 515, h).fill('#f2f6fa').fillColor('#111');
    let x = startX;
    texts.forEach((t, j) => {
      doc.fillColor('#111').text(t, x + 4, y + 4, { width: cols[j].width - 8, align: cols[j].align || 'left' });
      x += cols[j].width;
    });
    doc.y = y + h;
  });
  doc.moveTo(startX, doc.y).lineTo(555, doc.y).strokeColor('#ccc').lineWidth(0.5).stroke();
  doc.x = 40;
}

function totalsBlock(doc, lines) {
  doc.y += 8;
  for (const [label, value, bold] of lines) {
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10).fillColor('#111');
    doc.text(label, 330, y, { width: 125, align: 'right' });
    doc.text(value, 455, y, { width: 100, align: 'right' });
    doc.y = y + (bold ? 18 : 15);
  }
  doc.x = 40;
}

function billToBlock(doc, label, v) {
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#1f4e79').text(label, 40);
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#111').text(v.vendor_name);
  doc.font('Helvetica').fontSize(9).fillColor('#444');
  for (const line of [v.vendor_address, v.vendor_phone, v.vendor_email].filter(Boolean)) doc.text(line);
  doc.y += 12;
}

function billPdf(bill) {
  const s = getSettings();
  const cur = s.currency || '';
  return toBuffer((doc) => {
    header(doc, s, 'BILL', [
      ['Bill No', bill.bill_no],
      ['Date', bill.bill_date],
      ...(bill.due_date ? [['Due Date', bill.due_date]] : []),
    ]);
    billToBlock(doc, 'BILL TO', bill);
    table(
      doc,
      [
        { label: '#', width: 30, fn: (r) => r._i },
        { label: 'Item', width: 245, key: 'item_name' },
        { label: 'Qty', width: 70, align: 'right', fn: (r) => r.qty },
        { label: `Rate (${cur})`, width: 80, align: 'right', fn: (r) => fmt(r.rate) },
        { label: `Amount (${cur})`, width: 90, align: 'right', fn: (r) => fmt(r.amount) },
      ],
      bill.items.map((it, i) => ({ ...it, _i: i + 1 }))
    );
    const lines = [['Subtotal', fmt(bill.subtotal)]];
    if (bill.discount) lines.push(['Discount', '-' + fmt(bill.discount)]);
    if (bill.tax_percent) lines.push([`Tax (${bill.tax_percent}%)`, fmt(bill.tax_amount)]);
    lines.push([`Total (${cur})`, fmt(bill.total), true]);
    if (bill.paid) {
      lines.push(['Paid', fmt(bill.paid)]);
      lines.push([`Balance (${cur})`, fmt(bill.total - bill.paid), true]);
    }
    totalsBlock(doc, lines);
    if (bill.notes) {
      doc.y += 10;
      doc.font('Helvetica-Bold').fontSize(9).text('Notes');
      doc.font('Helvetica').fontSize(9).fillColor('#444').text(bill.notes);
    }
    if (s.bill_footer) {
      doc.y += 25;
      doc.font('Helvetica-Oblique').fontSize(9).fillColor('#666').text(s.bill_footer, 40, doc.y, { width: 515, align: 'center' });
    }
  });
}

function receiptPdf(payment, bill) {
  const s = getSettings();
  const cur = s.currency || '';
  return toBuffer((doc) => {
    header(doc, s, 'PAYMENT RECEIPT', [
      ['Receipt No', payment.receipt_no],
      ['Date', payment.payment_date],
    ]);
    billToBlock(doc, 'RECEIVED FROM', bill);
    table(
      doc,
      [
        { label: 'Against Bill', width: 110, fn: () => bill.bill_no },
        { label: 'Bill Date', width: 85, fn: () => bill.bill_date },
        { label: 'Method', width: 90, fn: () => payment.method || '' },
        { label: 'Reference', width: 120, fn: () => payment.reference || '' },
        { label: `Amount (${cur})`, width: 110, align: 'right', fn: () => fmt(payment.amount) },
      ],
      [{}]
    );
    totalsBlock(doc, [
      ['Bill Total', fmt(bill.total)],
      ['Total Received', fmt(bill.paid)],
      [`Balance (${cur})`, fmt(bill.total - bill.paid), true],
    ]);
    if (payment.notes) {
      doc.y += 10;
      doc.font('Helvetica').fontSize(9).fillColor('#444').text(payment.notes, 40);
    }
  });
}

function ledgerPdf(ledger) {
  const s = getSettings();
  const cur = s.currency || '';
  const v = ledger.vendor;
  const period = ledger.from || ledger.to ? `${ledger.from || 'Start'} to ${ledger.to || 'Today'}` : 'All dates';
  return toBuffer((doc) => {
    header(doc, s, 'VENDOR LEDGER', [
      ['Period', period],
      ['Printed', new Date().toISOString().slice(0, 10)],
    ]);
    billToBlock(doc, 'VENDOR', { vendor_name: v.name, vendor_address: v.address, vendor_phone: v.phone, vendor_email: v.email });
    table(
      doc,
      [
        { label: 'Date', width: 65, key: 'date' },
        { label: 'Ref', width: 75, key: 'ref' },
        { label: 'Description', width: 165, key: 'description' },
        { label: 'Debit', width: 70, align: 'right', fn: (r) => (r.debit ? fmt(r.debit) : '') },
        { label: 'Credit', width: 70, align: 'right', fn: (r) => (r.credit ? fmt(r.credit) : '') },
        { label: 'Balance', width: 70, align: 'right', fn: (r) => fmt(r.balance) },
      ],
      ledger.rows
    );
    totalsBlock(doc, [
      ['Total Debit', fmt(ledger.totals.debit)],
      ['Total Credit', fmt(ledger.totals.credit)],
      [`Receivable (${cur})`, fmt(ledger.closing_balance), true],
    ]);
  });
}

module.exports = { billPdf, receiptPdf, ledgerPdf, fmt };
