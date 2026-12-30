// A small .xlsx and .csv reader. An .xlsx file is a ZIP of XML, and the browser can already open both.
const bad = m => { throw new Error(m); };
const WRONG = 'That file couldn’t be read. Save it as .xlsx or .csv and try again.';
const LIMIT = 80 * 2 ** 20;

async function unzip(buf) {
  const v = new DataView(buf), u = new Uint8Array(buf), text = new TextDecoder();
  let end = buf.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) bad(WRONG);
  const files = {};
  let at = v.getUint32(end + 16, true), total = 0;
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(at, true) !== 0x02014b50) bad(WRONG);
    const how = v.getUint16(at + 10, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), n = v.getUint16(at + 28, true), start = v.getUint32(at + 42, true);
    files[text.decode(u.subarray(at + 46, at + 46 + n))] = { how, packed, size, start };
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return async name => {
    const f = files[name];
    if (!f) return null;
    if ((total += f.size) > LIMIT) bad('That workbook is too large to read safely.');
    const from = f.start + 30 + v.getUint16(f.start + 26, true) + v.getUint16(f.start + 28, true), raw = u.subarray(from, from + f.packed);
    if (f.how === 0) return text.decode(raw);
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts = [];
    for (let got = 0; ;) {                                            // the stated size can lie, so count what really comes out
      const { done, value } = await reader.read();
      if (done) break;
      if ((got += value.length) > LIMIT) bad('That workbook is too large to read safely.');
      parts.push(value);
    }
    return new Blob(parts).text();
  };
}
const xml = s => { const d = new DOMParser().parseFromString(s, 'application/xml'); if (d.querySelector('parsererror')) bad(WRONG); return d; };
const tags = (d, n) => [...d.getElementsByTagNameNS('*', n)];
const rich = el => tags(el, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
const column = ref => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)[0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

async function readXlsx(buf) {
  const open = await unzip(buf), book = await open('xl/workbook.xml');
  if (!book) bad(WRONG);
  const shared = tags(xml(await open('xl/sharedStrings.xml') || '<a/>'), 'si').map(rich);
  const rels = Object.fromEntries(tags(xml(await open('xl/_rels/workbook.xml.rels')), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')])), out = {};
  for (const s of tags(xml(book), 'sheet')) {
    const id = [...s.attributes].find(a => a.localName === 'id' && a.name !== 'sheetId')?.value, to = rels[id];
    const src = to && await open(to.startsWith('/') ? to.slice(1) : 'xl/' + to);
    if (!src) continue;
    const rows = [];
    for (const r of tags(xml(src), 'row')) {
      const n = +(r.getAttribute('r') || rows.length + 1);
      if (n > 5000) break;
      const row = [];
      for (const c of r.children) {
        if (c.localName !== 'c') continue;
        const k = c.getAttribute('r') ? column(c.getAttribute('r')) : row.length, t = c.getAttribute('t'), v = tags(c, 'v')[0]?.textContent;
        if (k >= 40) break;
        const val = t === 'inlineStr' ? rich(c) : v === undefined || t === 'e' ? null : t === 's' ? shared[+v] : t === 'str' ? v : t === 'b' ? v === '1' : +v;
        while (row.length < k) row.push(null);
        row[k] = val === '' ? null : val;
      }
      while (rows.length < n - 1) rows.push([]);
      rows[n - 1] = row;
    }
    const wide = Math.max(0, ...rows.map(r => r.length));
    out[s.getAttribute('name').trim()] = rows.map(r => [...r, ...Array(wide - r.length).fill(null)]);
  }
  return out;
}
function readCsv(buf) {
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { s = new TextDecoder('windows-1252').decode(buf); }
  if (s.includes('\0')) bad(WRONG);
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch !== '"') cell += ch; else if (s[i + 1] === '"') { cell += ch; i++; } else quoted = false; }
    else if (ch === '"' && !cell) quoted = true;
    else if (ch === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (ch !== '\r') cell += ch;
  }
  rows.at(-1).push(cell);
  return { Sheet: rows.slice(0, 5000) };
}
/** { sheet name: rows }, where a row is an array of values and empty cells are null. */
export async function readBook(file) {
  if (file.size > 25 * 2 ** 20) bad('That file is too large. The limit is 25 MB.');
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) return readCsv(buf);
  try { return await readXlsx(buf); } catch (e) { bad(/too large/.test(e.message) ? e.message : WRONG); }
}
