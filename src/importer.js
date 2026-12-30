// Saves the rows a person approved. Everything goes in together, or nothing does.
import * as db from './db.js';
import { api, bad } from './core.js';
import { isDict, yes, len, list, has, mod, str } from './util.js';
import { PREFIX, shift } from './stock.js';

export function commit(c) {
  let kind, nm, flags, id_, kid;
  const rows = c.body.items ?? null;
  if (!Array.isArray(rows) || !yes(rows) || len(rows) > 5000) {
    bad('Nothing to import.');
  }
  let [main, places, ids, made] = [c.body, {}, {}, 0];
  const madeKits = [], madeMachines = [];
  const zone = n =>
    has(n.toLowerCase(), 'alkon')
      ? 'Alkon drawers'
      : has(n.toLowerCase(), 'cupboard')
        ? 'Cupboards'
        : has(n.toLowerCase(), 'table')
          ? 'Tables'
          : has(n.toLowerCase(), 'computer lab')
            ? 'Computer lab'
            : 'Other';
  const place = n => {
    let r;
    n = n || 'Unsorted';
    if (!has(places, n.toLowerCase())) {
      r = c.one('SELECT id FROM locations WHERE name=?', n);
      places[n.toLowerCase()] = yes(r) ? r.id : c.insert('locations', { name: n, zone: zone(n) });
    }
    return places[n.toLowerCase()];
  };
  for (const [i, row] of list(rows).map((x, i) => [i, x])) {
    c.body = isDict(row) ? row : {};
    if (!c.flag('include', 1)) {
      continue;
    }
    kind = c.pick('kind', [...list(PREFIX)], 'component', 'type');
    nm = c.text('name', 'Name', { required: true, max: 160 });
    flags = list((c.body.flags ?? null) || [])
      .map(f => str(f).slice(0, 120))
      .slice(0, 6);
    id_ = c.insert('items', {
      code: db.next_code(c, 'items', PREFIX[kind]),
      name: nm,
      kind,
      category: c.text('category', undefined, { max: 60 }) || 'General',
      returnable: kind === 'tool' ? 1 : 0,
      min_qty: c.num('min_qty', undefined, { min: 0, default: 0 }),
      cost: c.num('cost', undefined, { min: 0 }),
      vendor: c.text('vendor'),
      notes: c.text('note', undefined, { max: 2000 }),
      hazard: c.text('hazard', undefined, { max: 60 }),
      ordered: c.num('ordered', undefined, { min: 0 }),
      unit: yes(mod(c.num('qty', undefined, { min: 0 }) || 1, 1)) ? 'units' : 'pcs',
      flag: list(flags)
        .filter(f => !['Not counted in the sheet', 'No place given'].includes(f))
        .join('; ')
        .slice(0, 200),
      created: db.now(),
    });
    ids[i] = id_;
    made += 1;
    shift(
      c,
      id_,
      place(c.text('place', undefined, { max: 80 })),
      c.text('bin', undefined, { max: 40 }),
      c.num('qty', 'Quantity', { min: 0 }),
      'import',
      true,
    );
    for (const x of list(((c.body.extra ?? null) || []).slice(0, 5))) {
      c.body = x;
      shift(
        c,
        id_,
        place(c.text('place', undefined, { max: 80 })),
        c.text('bin', undefined, { max: 40 }),
        c.num('qty', undefined, { min: 0 }),
        'import',
        true,
      );
    }
  }
  let kits = 0;
  for (const k of list(((main.kits ?? null) || []).slice(0, 200))) {
    c.body = isDict(k) ? k : {};
    if (!c.flag('include', 1)) {
      continue;
    }
    kid = c.insert('kits', {
      code: db.next_code(c, 'kits', 'SET'),
      name: c.text('name', 'Kit name', { required: true, max: 120 }),
      audience: c.text('audience', undefined, { max: 60 }),
      serves: 1,
      description: 'Imported from the activity sheet. Quantities are for one full class set, as written there. Check them once.',
    });
    madeKits.push(kid);
    for (const ln of list(((k.lines ?? null) || []).slice(0, 60))) {
      c.body = ln;
      c.insert('kit_lines', {
        kit_id: kid,
        item_id: ids[ln.row ?? null] ?? null,
        label: c.text('label', 'Item', { required: true, max: 160 }),
        qty: c.num('qty', undefined, { min: 0, default: 1 }) || 1,
        reusable: c.flag('reusable'),
      });
    }
    kits += 1;
  }
  let pcs = 0;
  for (const a of list(((main.assets ?? null) || []).slice(0, 1000))) {
    c.body = isDict(a) ? a : {};
    if (c.flag('include', 1)) {
      madeMachines.push(c.insert('machines', {
        code: db.next_code(c, 'machines', 'MCH', 3),
        name: c.text('name', 'Name', { required: true, max: 120 }),
        type: 'Computer',
        serial: c.text('serial', undefined, { max: 80 }),
        notes: c.text('notes', undefined, { max: 300 }),
        bookable: 0,
        location_id: place('Computer lab'),
        created: db.now(),
      }));
      pcs += 1;
    }
  }
  c.body = main;
  // remembered so one press can take it back
  c.run("INSERT OR REPLACE INTO meta VALUES('last_import',?)", JSON.stringify({ ts: db.now(), file: c.text('filename', undefined, { max: 120 }), items: Object.values(ids), kits: madeKits, machines: madeMachines }));
  c.log(
    'imported',
    'lab',
    0,
    `Imported ${made} items, ${kits} kits and ${pcs} computers from ${c.text('filename', undefined, { max: 120 }) || 'a spreadsheet'}`,
  );
  return { items: made, kits, assets: pcs, places: len(places) };
}
api('POST', '/api/import/commit', 'import', commit);
