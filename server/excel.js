const ExcelJS = require('exceljs');
const { getSettings } = require('./db');

async function ledgerXlsx(ledger) {
  const s = getSettings();
  const v = ledger.vendor;
  const wb = new ExcelJS.Workbook();
  wb.creator = s.company_name;
  const ws = wb.addWorksheet('Ledger', { views: [{ state: 'frozen', ySplit: 6 }] });
  ws.columns = [
    { key: 'date', width: 12 },
    { key: 'ref', width: 14 },
    { key: 'description', width: 42 },
    { key: 'debit', width: 14 },
    { key: 'credit', width: 14 },
    { key: 'balance', width: 14 },
  ];
  ws.mergeCells('A1:F1');
  ws.getCell('A1').value = s.company_name;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.mergeCells('A2:F2');
  ws.getCell('A2').value = `Vendor Ledger: ${v.name}`;
  ws.getCell('A2').font = { bold: true, size: 12 };
  ws.mergeCells('A3:F3');
  ws.getCell('A3').value = `Period: ${ledger.from || 'Start'} to ${ledger.to || 'Today'}`;
  ws.mergeCells('A4:F4');
  ws.getCell('A4').value = [v.email, v.phone].filter(Boolean).join(' | ');

  const head = ws.getRow(6);
  head.values = ['Date', 'Ref', 'Description', 'Debit', 'Credit', 'Balance'];
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } }));

  for (const r of ledger.rows) {
    ws.addRow({ date: r.date, ref: r.ref, description: r.description, debit: r.debit || null, credit: r.credit || null, balance: r.balance });
  }
  const tot = ws.addRow({ description: 'Total', debit: ledger.totals.debit, credit: ledger.totals.credit, balance: ledger.closing_balance });
  tot.font = { bold: true };
  ['D', 'E', 'F'].forEach((col) => (ws.getColumn(col).numFmt = '#,##0.00'));
  return wb.xlsx.writeBuffer();
}

module.exports = { ledgerXlsx };
