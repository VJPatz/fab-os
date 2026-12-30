// Reads a spreadsheet in the browser and proposes rows. Nothing is saved here: a person checks the list first.
// Understands a lab workbook with many differently shaped sheets, and a plain table with a name column.
import { readBook } from './xlsx.js';
import {
  yes,
  len,
  list,
  has,
  firstFull,
  str,
  int,
  float,
  round,
  mod,
  sum,
  maxOf,
  minOf,
  zip,
  range,
  sorted,
  isDigits,
  cap,
  search,
  matchStart,
  fullMatch,
  sub,
  findAll,
} from './util.js';

const bad = m => {
  throw new Error(m);
};
const fmt = n => String(+(+n).toFixed(3));
export const words = s => findAll(/[a-z0-9.]+/, s.toLowerCase());
export const stem = w => {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && ['ches', 'shes', 'sses', 'xes'].some(x => w.endsWith(x))) return w.slice(0, -2);
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
};

export const HEADS = {
  name: [
    'particulars',
    'item name',
    'component name',
    'component /material name',
    'material name',
    'items',
    'item',
    'name',
    'component',
    'material',
    'description',
    'part',
    'product',
  ],
  place: ['position / place', 'position/place', 'place', 'location', 'cupboard/ box', 'cupboard/box', 'storage', 'position', 'where'],
  bin: ['alkon number', 'alkon no', 'drawer no.', 'drawer', 'drawer no', 'bin', 'box', 'number', 'shelf', 'cupboard no'],
  found: ['qty found', 'quantity found', 'qty remaining', 'in alkon', 'available', 'in stock', 'stock', 'balance', 'count'],
  qty: ['qty', 'quantity', 'total qty', 'total', 'nos'],
  ordered: ['qty ordered', 'ordered'],
  kit: ['in kit'],
  colour: ['colours', 'colour', 'color', 'colors'],
  note: ['remark', 'remarks', 'remark/ note', 'note', 'notes', 'comment'],
  min: ['min', 'minimum', 'reorder level', 'reorder at', 'min qty'],
  cost: ['cost', 'price', 'rate', 'unit price', 'unit cost'],
  vendor: ['vendor', 'supplier', 'shop'],
};

export const CATEGORY = {
  'wood working': 'Woodworking',
  '3d': '3D printing',
  'stem activity': 'STEM activity',
  consumablesstationary: 'Stationery',
  safety: 'Safety',
  'computer lab storage': 'Computer lab',
};

// Sheets that repeat what other sheets already say: used to cross-check names, not to add stock twice.
export const INDEX_SHEETS =
  /^(index|blue alkon|yellow alkon|grey alkon|tables print|fixed cupboard|acrylic|tools and machines|storage containers|3d printer|computer lab$)/i;

export const TOOL =
  /\b(screwdriver|hammer|mallet|wrench|spanner|saw|chisel|clamp|scissors?|tape ?-|measuring tape|caliper|plier|stripper|cutter|multimeter|meter|soldering iron|iron stand|punch|spirit level|ruler|scale|knife|gun(?! sticks)|file \(|metal file|extractor|helping hands|pcb holder|desoldering|de-soldering|drilling machine|tester|vr|tripod|headphones?|keyboard|speaker|projector|3d pen|angle|puller|allen|hex key|planner|vise|wise|power supply 0|helmet|goggles|extinguisher|first aid|stapler|soldering mat|projector|mic\b)/i;

export const CONSUMABLE =
  /\b(filament|solder(?:ing)? (?:wire|paste|flux)|flux|wick|tape\b(?! ?-)|glue|fevi|araldite|resistors?|capacitors?|diode|led \d|led$|wire|screws?|nuts?|bolts?|nails?|blades?|sand ?paper|gloves|masks?|batter(?:y|ies)$|batter(?:y|ies)\b(?!.*(?:holder|connector|tester|pack))|paper|marker|pencil|eraser|ink|paint|cable ties|pins?\b|sheets?|cloth|yarn|threads?|needles|straws|balloons|baloons|chalk|clips?\b|bands|acetone|solution|wd 40|m-seal|fevibond|bearings|heat shrink|sticks|beads|cups|magnets|bags|colou?r powder|colou?r liquid|solvent)/i;

export const HAZARD = [
  [
    'Chemical',
    /\b(acetone|chol?orofou?r?o?m|chloroform|ipa solution|isopropyl|permaga?na?te|solvent|wd 40|flux|paints?|araldite|fevibond|acid(?! battery))\b/i,
  ],
  ['Lithium battery', /\b(li-?ion|li-?po|lipo|drone batteries)\b(?!.*(?:holder|charg))/i],
  ['Lead-acid battery', /lead acid/i],
  ['Sharp', /\b(blades?|knife|chisel|syringe|injection|metal needles|paper cutter|diamond cutter|gyro cutter|skewers)\b/i],
  ['Mains voltage', /\b(mcb|ac voltmeter|ac ammeter|fan regulator|spike guard|flex box)\b/i],
];

export const PLACE_FIX = [
  [/^fix(?:ed|es)? cupboard (?:no\.? ?)?(\d)$/i, 'Fixed cupboard $1'],
  [/^wood ?working table?s? (\d)$/i, 'Woodworking table $1'],
  [/^wood working table (\d)$/i, 'Woodworking table $1'],
  [/^(blue|yellow|grey|gray) alkon ?(\d?)$/i, (...m) => `${cap(m[1])} Alkon${yes(m[2]) ? ' ' + m[2] : ''}`],
  [/^cabin cup?b(?:oa|ao)rds? ?(\d)?$/i, (...m) => `Cabin cupboard${yes(m[1]) ? ' ' + m[1] : ''}`],
  [/^3d printer table$/i, '3D printer table'],
  [/^srs- ?right$/i, 'SRS right'],
  [/^srs-? ?below printer$/i, 'SRS below printer'],
];

export const NOWHERE = new Set(['', '-', 'not found', 'nd', 'na', 'n/a', 'none']);

export function clean(v) {
  if (v == null) {
    return '';
  }
  if (false && v === int(v)) {
    v = int(v);
  }
  return sub(/\s+/, ' ', str(v).replaceAll('\u0000', '')).trim();
}

/** (value, leftover). '-' means not counted; '2 boxes' keeps its words as a note. */
export function number(v) {
  const s = clean(v);
  if (['', '-'].includes(s)) {
    return [null, ''];
  }
  let m = fullMatch(/\d+(?:\.\d+)?/, s);
  if (yes(m)) {
    return [float(s), ''];
  }
  m = matchStart(/(\d+(?:\.\d+)?)\s+\D+$/, s);
  if (yes(m) && !has(s, '-') && !has(s, '/')) {
    return [float(m[1]), s];
  }
  return [null, s];
}

export function fix_place(s) {
  s = clean(s);
  if (has(NOWHERE, s.toLowerCase()) || fullMatch(/\d+/, s)) {
    return '';
  }
  for (const [rx, to] of list(PLACE_FIX)) {
    if (rx.test(s)) {
      return sub(rx, to, s);
    }
  }
  return s.slice(0, 1).toUpperCase() + s.slice(1, 80);
}

export function find_header(rows) {
  let cols, used, hits;
  let best = [0, 0, {}];
  for (const [i, r] of list(rows.slice(0, 12)).map((x, i) => [i, x])) {
    [cols, used] = [{}, new Set()];
    for (const [key, names] of Object.entries(HEADS)) {
      hits = list(r)
        .map((x, i) => [i, x])
        .filter(([j, v]) => !has(used, j) && has(names, clean(v).toLowerCase()))
        .map(([j, v]) => [key === 'name' ? names.indexOf(clean(v).toLowerCase()) : 0, j]);
      if (yes(hits)) {
        cols[key] = minOf(list(hits))[1];
        used.add(cols[key]);
      }
    }
    if (has(cols, 'name') && len(cols) > best[0]) {
      best = [len(cols), i, cols];
    }
  }
  return best;
}

export function tidy_name(n) {
  n = sub(/\s*-\s*$/, '', n);
  return yes(n) && yes(/^\p{Ll}/u.test(n)) ? n.slice(0, 1).toUpperCase() + n.slice(1) : n;
}

export function guess(name, category, unit_hint = '') {
  let kind;
  if (category === 'STEM activity') {
    kind = 'consumable';
  } else if (search(TOOL, name)) {
    kind = 'tool';
  } else if (search(CONSUMABLE, name) || ['Stationery'].includes(category)) {
    kind = 'consumable';
  } else if (category === 'Woodworking') {
    kind = 'tool';
  } else {
    kind = 'component';
  }
  const hazard =
    list(HAZARD)
      .filter(([h, rx]) => rx.test(name))
      .map(([h, rx]) => h)[0] ?? '';
  return [kind, hazard];
}

/** Fab OS's own layout: an Inventory sheet with Name, Type and Category, and optional Kits and Equipment sheets. One name on several lines is one item in several places. */
function parseOwn(book) {
  const table = (name, need) => {
    const rows = book[name] || [], head = (rows[0] || []).map(v => clean(v).toLowerCase());
    if (!need.every(k => head.includes(k))) return null;
    return rows.slice(1).map((r, i) => ({ row: i + 2, ...Object.fromEntries(head.map((k, j) => [k, clean(r[j])])) })).filter(r => r[need[0]]);
  };
  const lines = table('Inventory', ['name', 'type', 'category']);
  if (!lines) return null;
  const count = v => (/^\d+(\.\d+)?$/.test(v || '') ? +v : null), items = [], at = {};
  for (const r of lines) {
    const place = { place: (r.place || '').slice(0, 80), bin: (r.drawer || '').slice(0, 40), qty: count(r.count) }, k = r.name.toLowerCase();
    if (k in at) { items[at[k]].extra.push(place); continue; }
    at[k] = items.length;
    const kind = ['component', 'consumable', 'tool'].includes(r.type.toLowerCase()) ? r.type.toLowerCase() : 'component';
    items.push({ sheet: 'Inventory', row: r.row, name: r.name.slice(0, 160), category: r.category || 'General', kind, hazard: r.hazard || '', ...place, ordered: count(r.ordered), min_qty: count(r['reorder at']) || 0, cost: count(r.cost), vendor: r.vendor || '', note: (r.notes || '').slice(0, 1000), flags: r.check ? r.check.split('; ').map(x => x.slice(0, 120)).slice(0, 6) : [], extra: [] });
  }
  const kits = [];
  for (const r of table('Kits', ['kit', 'part']) || []) {
    let k = kits.find(x => x.name === r.kit && x.audience === (r.for || ''));
    if (!k) kits.push((k = { name: r.kit, audience: r.for || '', lines: [] }));
    k.lines.push({ label: r.part, qty: count(r.quantity) || 1, reusable: /^yes$/i.test(r.reusable || ''), row: at[(r['item in stock'] || '').toLowerCase()] ?? null });
  }
  const assets = (table('Equipment', ['name']) || []).map(r => ({ name: r.name, serial: r.serial || '', notes: r.notes || '' }));
  return { items, sheets: [{ name: 'Inventory', rows: lines.length, note: 'Fab OS layout' }], kits, assets };
}

export function parse(book) {
  const own = parseOwn(book);
  if (own) return own;
  let n, width, h, cols, got, cat, cabinet, before, carry, cell, name, nm;
  let [items, sheets, kits, assets] = [[], [], [], []];
  const single = len(book) === 1;
  for (const [title, rows] of Object.entries(book)) {
    if (
      title.toLowerCase() === 'computer lab' &&
      yes(rows) &&
      has(
        list(rows[0]).map(v => clean(v).toLowerCase()),
        'computer id',
      )
    ) {
      assets = computers(rows);
      sheets.push({ name: title, rows: 0, note: `${len(assets)} computers found, added as equipment` });
      continue;
    }
    if (matchStart(INDEX_SHEETS, title) && !yes(single)) {
      n = sum(
        list(rows)
          .filter(r => list(r).some(v => yes(clean(v))))
          .map(r => 1),
      );
      if (yes(n)) {
        sheets.push({ name: title, rows: 0, note: 'Index or label sheet, used as a cross-check only' });
      }
      continue;
    }
    [width, h, cols] = find_header(rows);
    if (title.toLowerCase() === 'computer lab storage') {
      got = computer_lab(rows);
      items.push(...got);
      sheets.push({ name: title, rows: len(got), note: 'Cupboard numbers read from section headings' });
      continue;
    }
    if (width < 2 && !(yes(single) && yes(width))) {
      n = sum(
        list(rows)
          .filter(r => list(r).some(v => yes(clean(v))))
          .map(r => 1),
      );
      if (yes(n)) {
        sheets.push({ name: title, rows: 0, note: 'No table found, skipped' });
      }
      continue;
    }
    cat = CATEGORY[title.toLowerCase()] ?? (!yes(single) ? title : 'General');
    cabinet = matchStart(/cabin cupboard ?\d*$/i, title);
    if (yes(cabinet)) {
      cat = 'Electronics';
    }
    before = len(items);
    carry = '';
    for (const [n, r] of list(rows.slice(h + 1)).map((x, i) => [i + (h + 2), x])) {
      cell = k => (has(cols, k) && cols[k] < len(r) ? clean(r[cols[k]]) : '');
      name = cell('name');
      if (cat === 'Electrical' && yes(cell('place'))) {
        carry = cell('place');
      }
      if (!yes(name) || name === '-') {
        continue;
      }
      items.push(make_row(title, cat, n, name, cell, r, cols, yes(cabinet) ? title : cat === 'Electrical' ? carry : ''));
    }
    if (title.toLowerCase() === 'wood working') {
      for (const [n, r] of list(rows.slice(h + 1)).map((x, i) => [i + (h + 2), x])) {
        nm = len(r) > 11 ? clean(r[11]) : '';
        if (yes(nm) && !HEADS.name.includes(nm.toLowerCase())) {
          items.push({ ...base_row(title, cat, n, nm), ...{ kind: 'consumable', flags: ['Listed without a quantity'] } });
        }
      }
    }
    sheets.push({ name: title, rows: len(items) - before, note: '' });
    if (title.toLowerCase() === 'stem activity') {
      kits = stem_kits(rows);
      if (yes(kits)) {
        sheets.at(-1).note = `${len(kits)} activity kits found beside the stock list`;
      }
    }
  }
  link_kits(kits, items);
  return { items, sheets, kits, assets };
}

export function computers(rows) {
  let d;
  const head = list(rows[0]).map(v => clean(v).toLowerCase());
  const out = [];
  for (const r of list(rows.slice(1))) {
    d = Object.fromEntries(
      zip(
        list(head),
        list(r).map(v => clean(v)),
      ),
    );
    if (yes(d['cpu id'] ?? null) || yes(d['computer id'] ?? null)) {
      out.push({
        name: `Computer ${(d['sr. no.'] ?? null) || len(out) + 1}`,
        serial: [yes(d['cpu id'] ?? null) ? `CPU ${d['cpu id']}` : '', yes(d['computer id'] ?? null) ? `ID ${d['computer id']}` : '']
          .filter(x => yes(x))
          .join(' / ')
          .slice(0, 80),
        notes: [d['issue observed ( )'] ?? '', d.remark ?? '']
          .filter(x => yes(x))
          .join('; ')
          .slice(0, 300),
      });
    }
  }
  return out;
}

export function base_row(sheet, cat, n, name) {
  name = tidy_name(name).slice(0, 160);
  const [kind, hazard] = guess(name, cat);
  return {
    sheet,
    row: n,
    name,
    category: cat,
    kind,
    hazard,
    place: '',
    bin: '',
    qty: null,
    ordered: null,
    min_qty: 0,
    cost: null,
    vendor: '',
    note: '',
    flags: [],
    extra: [],
  };
}

export function make_row(sheet, cat, n, name, cell, r, cols, carry) {
  let b, m;
  const it = base_row(sheet, cat, n, name);
  if (yes(cell('colour'))) {
    it.name = `${it.name} ${cell('colour')}`.slice(0, 160);
  }
  const place = cell('place') || carry;
  [it.place, b] = [fix_place(place), cell('bin')];
  it.bin = ['-', ''].includes(b) ? '' : b.slice(0, 40);
  if (has(it.place.toLowerCase(), 'alkon') && isDigits(it.bin)) {
    it.bin = `no. ${it.bin}`;
  }
  const [ordered, o_txt] = number(has(cols, 'ordered') ? r[cols.ordered] : null);
  let [found, f_txt] = number(has(cols, 'found') ? r[cols.found] : null);
  const [qty, q_txt] = number(has(cols, 'qty') ? r[cols.qty] : null);
  const has_found = has(cols, 'found');
  it.ordered = ordered;
  if (sheet.toLowerCase() === 'stem activity' || cat === 'Stationery') {
    found = qty != null ? found : null;
    if (qty != null && found != null && found !== qty) {
      it.flags.push(`Sheet says ${fmt(qty)} in total but ${fmt(found)} remaining`);
    }
  }
  it.qty = yes(has_found) ? found : qty;
  if (!yes(has_found) && qty == null && ordered != null) {
    it.qty = cat === '3D printing' ? ordered : null;
  }
  for (const t of [f_txt, q_txt, o_txt]) {
    if (yes(t)) {
      it.note = (it.note + ` Sheet quantity: ${t}.`).trim();
      if (t == f_txt || !yes(has_found)) {
        m = matchStart(/(\d+) Found Only/, t);
        if (yes(m)) {
          it.qty = float(m[1]);
        }
      }
    }
  }
  const [kit, _] = number(has(cols, 'kit') ? r[cols.kit] : null);
  if (yes(kit)) {
    if (sheet.toLowerCase() === 'robotics') {
      it.extra.push({ place: 'Pink drawers', bin: 'robotics kits', qty: kit });
    } else {
      it.note = (it.note + ` ${fmt(kit)} set aside in kits.`).trim();
    }
  }
  const rem = cell('note');
  if (yes(rem) && rem !== '-') {
    it.note = (rem.replace(/[ .,]+$/, '') + '.' + (yes(it.note) ? ' ' + it.note : '')).slice(0, 1000);
  }
  const low = rem.toLowerCase();
  if (it.qty == null) {
    it.flags.push('Not counted in the sheet');
  }
  if (yes(ordered) && it.qty != null && it.qty < ordered * 0.8 && yes(has_found)) {
    it.flags.push(`${fmt(ordered)} ordered, ${fmt(it.qty)} found`);
  }
  if (has(low, 'not found') || ['not found', 'nd'].includes(cell('place').toLowerCase()) || low === 'nd') {
    it.flags.push('Marked not found');
  }
  if (search(/\bneed to order\b|^order$|- order$/, low)) {
    it.flags.push('Marked for ordering');
  }
  if (!yes(it.place)) {
    it.flags.push('No place given');
  }
  if (len(words(it.name)) === 0 || len(sub(/\W/, '', it.name)) < 3 || name.startsWith('-')) {
    it.flags.push('Unclear name');
  }
  if (has(low, 'not working')) {
    it.flags.push('Marked not working');
  }
  const nums = findAll(/\b(\d+)\b(?= (?:are|packed|open|in|remai|new|remaing))/, low).map(x => int(x));
  if (it.qty != null && len(nums) >= 2 && sum(list(nums)) !== it.qty && sheet === 'Electronics' && sum(list(nums)) > it.qty * 0.5) {
    it.flags.push(`The remark adds up to ${sum(list(nums))}, not ${fmt(it.qty)}`);
  }
  it.min_qty = has(cols, 'min') ? number(r[cols.min])[0] || 0 : 0;
  it.cost = has(cols, 'cost') ? number(r[cols.cost])[0] : null;
  it.vendor = cell('vendor').slice(0, 200);
  return it;
}

export function computer_lab(rows) {
  let r, first, name, it, left, rem;
  let [out, side, cup] = [[], 'door side', ''];
  for (let [n, r] of list(rows.slice(1)).map((x, i) => [i + 2, x])) {
    r = [...r, ...Array(6).fill(null)];
    [first, name] = [clean(r[0]), clean(r[1])];
    if (yes(first) && !yes(name) && !isDigits(first)) {
      side = has(first.toLowerCase(), 'right') ? 'right side' : 'door side';
      continue;
    }
    if (isDigits(first)) {
      cup = first;
    }
    if (!yes(name)) {
      continue;
    }
    it = base_row('Computer Lab storage', 'Computer lab', n, name);
    [it.place, it.bin] = [`Computer lab, ${side}`, yes(cup) ? `cupboard ${cup}` : ''];
    [it.qty, left] = number(r[2]);
    rem = [clean(r[3]), clean(r[4]), yes(left) ? `Sheet quantity: ${left}` : ''].filter(x => yes(x)).join('; ');
    it.note = rem.slice(0, 500);
    if (it.qty == null) {
      it.flags.push('Not counted in the sheet');
    }
    if (has(name.toLowerCase(), 'project') || ['educobot', 'crooks radiometer', 'magnetic lavitation'].includes(name.toLowerCase())) {
      it.kind = 'tool';
    }
    out.push(it);
  }
  return out;
}

/** The activity table that sits to the right of the STEM stock list. */
export function stem_kits(rows) {
  let r, g, act, mat, q, how, typ, n, txt;
  let [kits, grade, cur] = [[], '', null];
  for (let r of list(rows.slice(1, 60))) {
    r = [...r.map(clean), ...Array(24).fill('')];
    g = list(r.slice(14, 17)).find(v => matchStart(/grade \d/i, v)) ?? '';
    if (yes(g)) {
      [grade, cur] = [g, null];
    }
    [act, mat, q, how, typ] = [r[16], r[17], r[18], r[19], r[20]];
    if (['stem activity'].includes(act.toLowerCase()) || (yes(g) && act === g)) {
      act = '';
    }
    if (yes(act)) {
      cur = { name: act, audience: grade, lines: [], group: how.toLowerCase() === 'group' };
      kits.push(cur);
    }
    if (yes(mat) && cur != null && !['ready model', 'materials'].includes(mat.toLowerCase())) {
      [n, txt] = number(q);
      cur.lines.push({ label: mat, qty: n || 1, reusable: typ.toLowerCase().startsWith('repeat'), unsure: n == null, note: txt });
    } else if (mat.toLowerCase() === 'ready model' && cur != null) {
      cur.lines.push({ label: `${cur.name} ready model`, qty: 1, reusable: true, unsure: false, note: '' });
    }
  }
  return list(kits).filter(k => yes(k.lines));
}

export const SAME = {
  'wool (in meter)': 'wool yarn',
  'medum size paper cups': 'medium size paper cups',
  'wooden clips': 'wooden clips',
  syringes: 'syringe with needles',
  fevikwik: '',
  scissors: 'child friendly scissors',
  'chain for keychain': 'chain of keychain',
  'reflective paper': 'reflective sheets',
  'ohp sheet': 'ohp sheets',
  'glossy paper': 'a4 glossy paper',
  'cello tape': 'transparent cello tape - 1in',
  led: '',
  pcb: '',
  acrylic: '',
  beads: 'beads small - pink',
  cardboard: 'cardboard sheets',
  'rubber bands': 'rubber bands',
  'rubber band': 'rubber bands',
  'a4 plain paper': '',
  'sketch pens': 'sketch pens -old - multiple',
  'coin cell': 'cmos 2032 battery',
  'battery holder': 'cmos battery holder',
  '3d filament': '',
  'plastic playing card - sets': 'playing plastic cards',
};

/** Connect kit materials to stock rows when the names clearly agree. Leaves the rest unlinked. */
export function link_kits(kits, items) {
  let want;
  const key = s => sorted(words(s).map(w => stem(w))).join(' ');
  const by = {};
  for (const [i, it] of list(items).map((x, i) => [i, x])) {
    by[key(it.name)] ??= i;
  }
  for (const k of list(kits)) {
    for (const ln of list(k.lines)) {
      want = SAME[ln.label.toLowerCase()] ?? ln.label;
      ln.row = yes(want) ? (by[key(want)] ?? null) : null;
    }
  }
}

/** Read a file and flag what a person should look at. `have` is the list of item names already in Fab OS. */
export async function preview(file, have) {
  const out = parse(await readBook(file));
  if (!out.items.length) bad('No item table found. The sheet needs a column called Name, Item or Particulars.');
  const key = n => sorted(words(n).map(stem)).join(' '),
    known = new Set(have.map(key)),
    seen = {};
  for (const it of out.items) {
    const k = key(it.name);
    if (known.has(k)) {
      it.flags.push('Already in Fab OS');
      it.exists = true;
    } else if (seen[k]) it.flags.push(`Same name as ${seen[k].sheet} row ${seen[k].row}`);
    else seen[k] = it;
  }
  return out;
}
