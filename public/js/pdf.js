// PDF generation in the browser (jsPDF + autotable, loaded from /vendor).
import { money } from './logic.js';

const BLUE = [31, 78, 121];

function newDoc() {
  const { jsPDF } = window.jspdf;
  return new jsPDF({ unit: 'pt', format: 'a4' });
}

function header(doc, s, title, rightLines) {
  let x = 40;
  const top = 40;
  const m = /^data:image\/(png|jpe?g);base64,/i.exec(s.company_logo || '');
  if (m) {
    try {
      doc.addImage(s.company_logo, m[1].toUpperCase().replace('JPG', 'JPEG'), 40, top, 60, 60, undefined, 'FAST');
      x = 110;
    } catch { /* bad logo */ }
  }
  doc.setFont('helvetica', 'bold').setFontSize(16).setTextColor(17);
  doc.text(s.company_name || '', x, top + 14, { maxWidth: 260 });
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(70);
  let y = top + 30;
  for (const line of [s.company_address, s.company_phone, s.company_email].filter(Boolean)) {
    const lines = doc.splitTextToSize(String(line), 260);
    doc.text(lines, x, y);
    y += lines.length * 11;
  }
  doc.setFont('helvetica', 'bold').setFontSize(20).setTextColor(...BLUE);
  doc.text(title, 555, top + 16, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(17);
  let ry = top + 34;
  for (const [k, v] of rightLines) {
    doc.text(`${k}: ${v}`, 555, ry, { align: 'right' });
    ry += 13;
  }
  y = Math.max(y, ry, m ? top + 66 : 0) + 6;
  doc.setDrawColor(...BLUE).setLineWidth(1.5).line(40, y, 555, y);
  return y + 18;
}

function partyBlock(doc, y, label, p) {
  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...BLUE).text(label, 40, y);
  doc.setFontSize(11).setTextColor(17).text(p.name || '', 40, y + 14);
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(70);
  y += 27;
  for (const line of [p.address, p.phone, p.email].filter(Boolean)) {
    const lines = doc.splitTextToSize(String(line), 300);
    doc.text(lines, 40, y);
    y += lines.length * 11;
  }
  return y + 8;
}

function table(doc, y, head, body, columnStyles) {
  doc.autoTable({
    startY: y,
    head: [head],
    body,
    margin: { left: 40, right: 40 },
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 5, textColor: 17 },
    headStyles: { fillColor: BLUE, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [242, 246, 250] },
    columnStyles,
  });
  return doc.lastAutoTable.finalY + 10;
}

function totals(doc, y, lines) {
  for (const [label, value, bold] of lines) {
    if (y > 780) { doc.addPage(); y = 50; }
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(bold ? 11 : 10).setTextColor(17);
    doc.text(label, 450, y, { align: 'right' });
    doc.text(value, 555, y, { align: 'right' });
    y += bold ? 18 : 15;
  }
  return y;
}

const R = { halign: 'right' };

export function billPdf(bill, s) {
  const cur = s.currency || '';
  const doc = newDoc();
  let y = header(doc, s, 'BILL', [['Bill No', bill.bill_no], ['Date', bill.bill_date], ...(bill.due_date ? [['Due Date', bill.due_date]] : [])]);
  y = partyBlock(doc, y, 'BILL TO', { name: bill.vendor_name, address: bill.vendor_address, phone: bill.vendor_phone, email: bill.vendor_email });
  y = table(
    doc, y,
    ['#', 'Item', 'Qty', `Rate (${cur})`, `Amount (${cur})`],
    bill.items.map((it, i) => [i + 1, it.item_name, it.qty, money(it.rate), money(it.amount)]),
    { 0: { cellWidth: 28 }, 2: { ...R, cellWidth: 60 }, 3: { ...R, cellWidth: 85 }, 4: { ...R, cellWidth: 95 } }
  );
  const lines = [['Subtotal', money(bill.subtotal)]];
  if (bill.discount) lines.push(['Discount', '-' + money(bill.discount)]);
  if (bill.tax_percent) lines.push([`Tax (${bill.tax_percent}%)`, money(bill.tax_amount)]);
  lines.push([`Total (${cur})`, money(bill.total), true]);
  if (bill.paid) {
    lines.push(['Paid', money(bill.paid)]);
    lines.push([`Balance (${cur})`, money(bill.total - bill.paid), true]);
  }
  y = totals(doc, y + 6, lines);
  if (bill.notes) {
    doc.setFont('helvetica', 'bold').setFontSize(9).text('Notes', 40, y + 10);
    doc.setFont('helvetica', 'normal').setTextColor(70).text(doc.splitTextToSize(bill.notes, 515), 40, y + 23);
    y += 40;
  }
  if (s.bill_footer) doc.setFont('helvetica', 'italic').setFontSize(9).setTextColor(100).text(s.bill_footer, 297, y + 25, { align: 'center' });
  return doc;
}

export function receiptPdf(payment, bill, s) {
  const cur = s.currency || '';
  const doc = newDoc();
  let y = header(doc, s, 'PAYMENT RECEIPT', [['Receipt No', payment.receipt_no], ['Date', payment.payment_date]]);
  y = partyBlock(doc, y, 'RECEIVED FROM', { name: bill.vendor_name, address: bill.vendor_address, phone: bill.vendor_phone, email: bill.vendor_email });
  y = table(doc, y, ['Against Bill', 'Bill Date', 'Method', 'Reference', `Amount (${cur})`],
    [[bill.bill_no, bill.bill_date, payment.method || '', payment.reference || '', money(payment.amount)]], { 4: R });
  y = totals(doc, y + 6, [['Bill Total', money(bill.total)], ['Total Received', money(bill.paid)], [`Balance (${cur})`, money(bill.total - bill.paid), true]]);
  if (payment.notes) doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(70).text(doc.splitTextToSize(payment.notes, 515), 40, y + 12);
  return doc;
}

export function ledgerPdf(l, s) {
  const cur = s.currency || '';
  const v = l.vendor;
  const period = l.from || l.to ? `${l.from || 'Start'} to ${l.to || 'Today'}` : 'All dates';
  const doc = newDoc();
  let y = header(doc, s, 'VENDOR LEDGER', [['Period', period], ['Printed', new Date().toISOString().slice(0, 10)]]);
  y = partyBlock(doc, y, 'VENDOR', v);
  y = table(doc, y, ['Date', 'Ref', 'Description', 'Debit', 'Credit', 'Balance'],
    l.rows.map((r) => [r.date, r.ref, r.description, r.debit ? money(r.debit) : '', r.credit ? money(r.credit) : '', money(r.balance)]),
    { 0: { cellWidth: 62 }, 1: { cellWidth: 72 }, 3: { ...R, cellWidth: 70 }, 4: { ...R, cellWidth: 70 }, 5: { ...R, cellWidth: 75 } });
  totals(doc, y + 6, [['Total Debit', money(l.totals.debit)], ['Total Credit', money(l.totals.credit)], [`Receivable (${cur})`, money(l.closing_balance), true]]);
  return doc;
}

/** base64 (no data: prefix) for email attachments */
export const pdfBase64 = (doc) => doc.output('datauristring').split(',')[1];
