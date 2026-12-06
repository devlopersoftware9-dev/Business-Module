// Ledger export to .xlsx (ExcelJS browser build, loaded on demand).
let loading;
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve();
  loading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/vendor/exceljs.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('Could not load Excel library'));
    document.head.appendChild(s);
  });
  return loading;
}

export async function ledgerXlsx(l, settings) {
  await loadExcelJS();
  const v = l.vendor;
  const wb = new window.ExcelJS.Workbook();
  wb.creator = settings.company_name;
  const ws = wb.addWorksheet('Ledger', { views: [{ state: 'frozen', ySplit: 6 }] });
  ws.columns = [{ width: 12 }, { width: 14 }, { width: 42 }, { width: 14 }, { width: 14 }, { width: 14 }];
  const title = (cell, text, size) => {
    ws.mergeCells(`${cell}:F${cell.slice(1)}`);
    ws.getCell(cell).value = text;
    if (size) ws.getCell(cell).font = { bold: true, size };
  };
  title('A1', settings.company_name, 14);
  title('A2', `Vendor Ledger: ${v.name}`, 12);
  title('A3', `Period: ${l.from || 'Start'} to ${l.to || 'Today'}`);
  title('A4', [v.email, v.phone].filter(Boolean).join(' | '));
  const head = ws.getRow(6);
  head.values = ['Date', 'Ref', 'Description', 'Debit', 'Credit', 'Balance'];
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } }));
  for (const r of l.rows) ws.addRow([r.date, r.ref, r.description, r.debit || null, r.credit || null, r.balance]);
  const tot = ws.addRow(['', '', 'Total', l.totals.debit, l.totals.credit, l.closing_balance]);
  tot.font = { bold: true };
  ['D', 'E', 'F'].forEach((c) => (ws.getColumn(c).numFmt = '#,##0.00'));
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
