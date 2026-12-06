// Minimal in-memory mocks of the Google Apps Script services used by Code.gs,
// so the real Code.gs can be run and tested in Node.
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto');

function makeSheet(name) {
  const sh = {
    name, data: [], // array of rows (arrays)
    getName: () => sh.name,
    setName: (n) => { sh.name = n; return sh; },
    getLastRow: () => { let n = sh.data.length; while (n > 0 && sh.data[n - 1].every((v) => v === '' || v == null)) n--; return n; },
    getMaxRows: () => 1000,
    setFrozenRows: () => sh,
    setColumnWidth: () => sh,
    appendRow: (row) => { sh.data.splice(sh.getLastRow(), 0, row.slice()); return sh; },
    deleteRow: (i) => { sh.data.splice(i - 1, 1); return sh; },
    getRange: (r, c, nr = 1, nc = 1) => {
      if (typeof r === 'string') { const m = /^([A-Z])(\d+)$/.exec(r); c = m[1].charCodeAt(0) - 64; r = Number(m[2]); }
      const rng = {
        setValues: (vals) => { vals.forEach((row, i) => { while (sh.data.length < r + i) sh.data.push([]); row.forEach((v, j) => (sh.data[r - 1 + i][c - 1 + j] = v)); }); return rng; },
        setValue: (v) => rng.setValues([[v]]),
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const row = sh.data[r - 1 + i] || []; const v = row[c - 1 + j]; return v === undefined ? '' : v; })),
      };
      for (const f of ['setFontWeight', 'setBackground', 'setFontColor', 'setNumberFormat', 'setFontSize']) rng[f] = () => rng;
      return rng;
    },
  };
  return sh;
}

function makeSpreadsheet(id) {
  const ss = {
    id, sheets: [makeSheet('Sheet1')],
    getId: () => id,
    getSheetByName: (n) => ss.sheets.find((s) => s.name === n) || null,
    insertSheet: (n) => { const s = makeSheet(n); ss.sheets.push(s); return s; },
    getSheets: () => ss.sheets,
    deleteSheet: (s) => { ss.sheets = ss.sheets.filter((x) => x !== s); },
  };
  return ss;
}

function blob(bytes, contentType, name) {
  const b = {
    bytes: Buffer.from(bytes), contentType, name,
    getBytes: () => [...b.bytes],
    getName: () => b.name,
    setName: (n) => { b.name = n; return b; },
    getDataAsString: () => b.bytes.toString('utf8'),
    getAs: (t) => blob(Buffer.concat([Buffer.from('%PDF-1.4 FAKE\n'), b.bytes]), t, b.name),
  };
  return b;
}

function createContext({ tz = 'Asia/Karachi', me = 'owner@gmail.test' } = {}) {
  const active = makeSpreadsheet('main');
  const sentMail = [];
  const Gmail = {
    Users: {
      Messages: {
        send: (res) => {
          const raw = Buffer.from(res.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
          const id = 'msg' + (sentMail.length + 1);
          const threadId = res.threadId || 'thread-' + id;
          const messageId = `<gmail-${id}@mail.gmail.com>`;
          sentMail.push({ raw, threadId: res.threadId, id, messageId });
          return { id, threadId };
        },
        get: (_me, id) => ({ payload: { headers: [{ name: 'Message-ID', value: sentMail.find((m) => m.id === id).messageId }] } }),
      },
      Labels: { list: () => ({}) },
    },
  };
  const ctx = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => active, create: (n) => makeSpreadsheet('tmp-' + n), flush: () => {} },
    Session: { getScriptTimeZone: () => tz, getEffectiveUser: () => ({ getEmail: () => me }), getActiveUser: () => ({ getEmail: () => me }) },
    Utilities: {
      formatDate: (d, _tz, _f) => new Date(d.getTime() + 5 * 3600e3).toISOString().slice(0, 10),
      getUuid: () => crypto.randomUUID(),
      Charset: { UTF_8: 'utf8' },
      base64Encode: (x) => Buffer.from(typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x)).toString('base64'),
      base64EncodeWebSafe: (x) => Buffer.from(typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      newBlob: (data, type, name) => blob(Buffer.from(data, 'utf8'), type, name),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    HtmlService: { createHtmlOutputFromFile: () => { const o = { setTitle: () => o, addMetaTag: () => o, setXFrameOptionsMode: () => o }; return o; }, XFrameOptionsMode: { DEFAULT: 0, ALLOWALL: 1 } },
    UrlFetchApp: { fetch: () => ({ getContent: () => [...Buffer.from('PK\x03\x04 fake xlsx')] }) },
    ScriptApp: { getOAuthToken: () => 'token' },
    DriveApp: { getFileById: () => ({ setTrashed: () => {} }) },
    GmailApp: { sendEmail: (to, subject) => sentMail.push({ raw: `To: ${to}\r\nSubject: ${subject}\r\n`, test: true }) },
    Gmail,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  ctx.doGet();
  return { ctx, sentMail, spreadsheet: active, call: (action, payload) => JSON.parse(ctx.api(action, JSON.stringify(payload || {}))) };
}

module.exports = { createContext };
