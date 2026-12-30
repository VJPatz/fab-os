// Items, places, stock movements, loans, kits, counts and requisitions.
import * as db from './db.js';
import { ApiError, api, bad, can, fmt } from './core.js';
import { yes, isDict, len, list, has, str, int, float, round, sum, sorted, isDigits, token, below, DAY, span, Stamp, Day } from './util.js';

export const KINDS = ['component', 'consumable', 'tool', 'kitpart'];

export const PREFIX = { component: 'CMP', consumable: 'CON', tool: 'TOL', kitpart: 'KIT' };

export function collect(c, spec, partial) {
  return Object.fromEntries(
    Object.entries(spec)
      .filter(([k, fn]) => !yes(partial) || has(c.body, k))
      .map(([k, fn]) => [k, fn(c)]),
  );
}

export const ITEM = {
  name: c => c.text('name', 'Name', { required: true, max: 160 }),
  category: c => c.text('category', 'Category', { max: 60 }) || 'General',
  unit: c => c.text('unit', 'Unit', { max: 20 }) || 'pcs',
  returnable: c => c.flag('returnable'),
  min_qty: c => c.num('min_qty', 'Reorder level', { min: 0, default: 0 }),
  cost: c => c.num('cost', 'Cost', { min: 0 }),
  vendor: c => c.text('vendor', 'Vendor'),
  aliases: c => c.text('aliases', 'Other names', { max: 400 }),
  notes: c => c.text('notes', 'Notes', { max: 4000 }),
  hazard: c => c.text('hazard', 'Hazard', { max: 60 }),
  flag: c => c.text('flag', 'Flag', { max: 200 }),
};

export const ITEM_SQL = `
SELECT i.*, (SELECT SUM(qty) FROM stock s WHERE s.item_id=i.id) AS qty,
 (SELECT COUNT(*) FROM stock s WHERE s.item_id=i.id AND s.qty IS NULL) AS uncounted,
 (SELECT COALESCE(SUM(qty-returned-lost),0) FROM loans l WHERE l.item_id=i.id AND l.closed_at IS NULL) AS out,
 (SELECT COALESCE(SUM(reserved),0) FROM bom b JOIN projects p ON p.id=b.project_id WHERE b.item_id=i.id AND p.status IN('active','idea','hold')) AS reserved,
 (SELECT GROUP_CONCAT(l.name || CASE WHEN s.bin<>'' THEN ' · '||s.bin ELSE '' END, ' | ') FROM stock s JOIN locations l ON l.id=s.location_id WHERE s.item_id=i.id) AS places
FROM items i `;

/** Plain rules, in order: what should a person know about this item? */
export function item_state(r) {
  const known = r.qty != null;
  const q = r.qty || 0;
  r.free = yes(known) ? Math.max(0, round(q - (r.reserved || 0), 3)) : null;
  if (r.status === 'retired') {
    return 'retired';
  }
  if (!yes(known)) {
    return 'uncounted';
  }
  if (q <= 0 && !r.uncounted) {
    return 'out';
  }
  if (r.min_qty && q <= r.min_qty && !r.uncounted) {
    return 'low';
  }
  return 'ok';
}

export function list_items(c, where = '', ...a) {
  const out = c.all(ITEM_SQL + where + ' ORDER BY i.name COLLATE NOCASE', ...list(a));
  for (const r of list(out)) {
    r.state = item_state(r);
  }
  return out;
}

export function items(c) {
  return list_items(c, yes(c.query.all ?? null) ? '' : "WHERE i.status='active'");
}
api('GET', '/api/items', 'view', items);

export function item_full(c, id_) {
  const found = list_items(c, 'WHERE i.id=?', id_);
  if (!yes(found)) {
    throw new ApiError(404, 'That item no longer exists.');
  }
  const r = found[0];
  r.stock = c.all('SELECT s.*, l.name AS location FROM stock s JOIN locations l ON l.id=s.location_id WHERE s.item_id=? ORDER BY s.qty DESC', id_);
  r.loans = open_loans(c, 'AND l.item_id=?', id_);
  r.moves = c.all(
    `SELECT m.*, u.name AS who, l.name AS location, p.name AS project FROM moves m LEFT JOIN users u ON u.id=m.user_id
        LEFT JOIN locations l ON l.id=m.location_id LEFT JOIN projects p ON p.id=m.project_id WHERE m.item_id=? ORDER BY m.id DESC LIMIT 60`,
    id_,
  );
  r.forecast = forecast(c, r);
  r.kits = c.all('SELECT k.id,k.name,k.audience,kl.qty FROM kit_lines kl JOIN kits k ON k.id=kl.kit_id WHERE kl.item_id=? AND k.active=1', id_);
  r.projects = c.all(
    "SELECT p.id,p.name,b.qty,b.reserved,b.issued FROM bom b JOIN projects p ON p.id=b.project_id WHERE b.item_id=? AND p.status<>'archived'",
    id_,
  );
  return r;
}

export function item(c, id) {
  return item_full(c, id);
}
api('GET', '/api/items/{id}', 'view', item);

/** Resolve any scanned label to the thing it belongs to. */
export function item_code(c, code) {
  let r;
  code = code.trim().toUpperCase();
  for (const [table, kind] of [
    ['items', 'item'],
    ['machines', 'machine'],
    ['projects', 'project'],
    ['kits', 'kit'],
  ]) {
    r = c.one(`SELECT id,name FROM ${table} WHERE code=?`, code);
    if (yes(r)) {
      return { type: kind, ...r };
    }
  }
  if (code.startsWith('LOC-') && isDigits(code.slice(4))) {
    r = c.one('SELECT id,name FROM locations WHERE id=?', int(code.slice(4)));
    if (yes(r)) {
      return { type: 'location', ...r };
    }
  }
  throw new ApiError(404, `No label called ${code.slice(0, 40)} in Fab OS.`);
}
api('GET', '/api/items/code/{code}', 'view', item_code);

export function item_add(c) {
  let q;
  const kind = c.pick('kind', KINDS, 'component', 'type');
  const data = collect(c, ITEM, false);
  if (!has(c.body, 'returnable')) {
    data.returnable = kind === 'tool' ? 1 : 0;
  }
  const twin = c.one("SELECT id,name FROM items WHERE name=? COLLATE NOCASE AND status='active'", data.name);
  if (yes(twin) && !c.flag('force')) {
    throw new ApiError(409, `“${twin.name}” already exists. Add stock to it instead, or save anyway.`, { twin: twin.id });
  }
  const code = db.next_code(c, 'items', PREFIX[kind]);
  const id_ = c.insert('items', { code, kind, created: db.now(), ...data });
  c.log('created', 'item', id_, `Added ${data.name} (${code})`);
  const loc = c.ref('location_id', 'locations', 'place');
  if (yes(loc)) {
    q = c.num('qty', 'Quantity', { min: 0 });
    shift(c, id_, loc, c.text('bin', 'Drawer', { max: 40 }), q, 'opening', true);
  }
  return item_full(c, id_);
}
api('POST', '/api/items', 'item.edit', item_add);

export function item_edit(c, id) {
  const old = c.get('items', id, 'item');
  const data = collect(c, ITEM, true);
  if (has(c.body, 'kind')) {
    data.kind = c.pick('kind', KINDS, undefined, 'type');
  }
  if (has(c.body, 'status')) {
    data.status = c.pick('status', ['active', 'retired']);
    if (data.status === 'retired' && c.val('SELECT 1 FROM loans WHERE item_id=? AND closed_at IS NULL', id)) {
      bad('Some of these are still out on loan. Close those loans first.');
    }
  }
  c.update('items', id, data);
  c.log(
    'changed',
    'item',
    id,
    `${old.name}: ` +
      Object.entries(data)
        .filter(([k, v]) => (old[k] ?? null) !== v)
        .map(([k, v]) => `${k} → ${str(v).slice(0, 60)}`)
        .join(', ')
        .slice(0, 400),
  );
  return item_full(c, id);
}
api('PATCH', '/api/items/{id}', 'item.edit', item_edit);

// ------------------------------------------------------------------ movements
/** The only function that changes a stock figure. Everything else calls it. */
export function shift(c, item_id, location_id, bin, delta, reason, absolute = false, kw = {}) {
  let sid, fresh, after, change, name;
  let row = c.one('SELECT * FROM stock WHERE item_id=? AND location_id=? AND bin=?', item_id, location_id, bin);
  if (!yes(row)) {
    sid = c.insert('stock', { item_id, location_id, bin, qty: delta == null ? null : 0 });
    row = c.one('SELECT * FROM stock WHERE id=?', sid);
    fresh = true;
  } else {
    fresh = false;
  }
  const before = row.qty;
  if (yes(absolute)) {
    after = delta;
    change = delta != null ? (delta || 0) - (before || 0) : 0;
    c.run('UPDATE stock SET qty=?, counted_at=? WHERE id=?', after, delta != null ? db.now() : null, row.id);
  } else if (before == null && !yes(fresh)) {
    [after, change] = [null, delta];
  } else {
    [after, change] = [round((before || 0) + delta, 3), delta];
    if (after < 0) {
      name = c.val('SELECT name FROM items WHERE id=?', item_id);
      throw new ApiError(409, `Only ${fmt(before || 0)} ${name} here, not ${fmt(-delta)}.`);
    }
    c.run('UPDATE stock SET qty=? WHERE id=?', after, row.id);
  }
  return c.insert('moves', {
    ts: db.now(),
    user_id: yes(c.user) ? c.user.id : null,
    item_id,
    location_id,
    bin,
    delta: round(change, 3),
    balance: after,
    reason,
    ...kw,
  });
}

/** Choose where to take from: the asked place, else the fullest one, else spread out. */
export function pick_sources(c, item_id, qty, location_id = null, bin = null) {
  let plan, left, n;
  let sql = 'SELECT s.*, l.name AS location FROM stock s JOIN locations l ON l.id=s.location_id WHERE s.item_id=?';
  const args = [item_id];
  if (yes(location_id)) {
    sql += ' AND s.location_id=?';
    args.push(location_id);
    if (bin != null) {
      sql += ' AND s.bin=?';
      args.push(bin);
    }
  }
  const places = c.all(sql + ' ORDER BY s.qty DESC', ...list(args));
  if (!yes(places)) {
    throw new ApiError(409, 'This item has no place yet. Add one on its page first.');
  }
  const known = list(places).filter(p => p.qty != null);
  for (const p of list(known)) {
    if (p.qty >= qty) {
      return [[p, qty]];
    }
  }
  const total = sum(list(known).map(p => p.qty));
  if (total >= qty) {
    [plan, left] = [[], qty];
    for (const p of list(known)) {
      n = Math.min(left, p.qty);
      if (n > 0) {
        plan.push([p, round(n, 3)]);
        left = round(left - n, 3);
      }
      if (left <= 0) {
        return plan;
      }
    }
  }
  const loose = list(places).filter(p => p.qty == null);
  if (yes(loose)) {
    return [[loose[0], qty]];
  }
  throw new ApiError(409, `Only ${fmt(total)} in stock, not ${fmt(qty)}.`, { available: total });
}

export function do_take(
  c,
  item_id,
  qty,
  {
    borrow,
    location_id = null,
    bin = null,
    project_id = null,
    person = '',
    due = null,
    note = '',
    reason = null,
    batch = null,
    kit_run_id = null,
  } = {},
) {
  let loan, line;
  const it = c.get('items', item_id, 'item');
  if (it.status !== 'active') {
    bad(`${it.name} is retired.`);
  }
  if (['pcs', 'set', 'sets', 'pack', 'packs', 'box'].includes(it.unit) && it.kind === 'tool' && qty !== int(qty)) {
    bad('Tools are counted in whole numbers.', { field: 'qty' });
  }
  batch ||= token(6);
  for (const [place, n] of list(pick_sources(c, item_id, qty, location_id, bin))) {
    loan = null;
    if (yes(borrow)) {
      loan = c.insert('loans', {
        item_id,
        qty: n,
        location_id: place.location_id,
        bin: place.bin,
        user_id: c.user.id,
        person,
        project_id,
        out_at: db.now(),
        due,
        note,
        kit_run_id,
      });
    }
    shift(c, item_id, place.location_id, place.bin, -n, reason || (yes(borrow) ? 'borrow' : 'use'), undefined, {
      project_id,
      loan_id: loan,
      person,
      note,
      batch,
    });
  }
  if (yes(project_id)) {
    line = c.one('SELECT * FROM bom WHERE project_id=? AND item_id=?', project_id, item_id);
    if (yes(line)) {
      c.update('bom', line.id, { issued: round(line.issued + qty, 3), reserved: Math.max(0, round(line.reserved - qty, 3)) });
    }
  }
  return [it, batch];
}

export function take(c) {
  let batch, admins;
  const item_id = c.ref('item_id', 'items', 'item', true);
  const qty = c.qty();
  let it = c.get('items', item_id, 'item');
  const borrow = c.flag('borrow', it.returnable);
  const project_id = c.ref('project_id', 'projects', 'project');
  let due = c.date('due', 'Due date');
  if (yes(borrow) && !yes(due)) {
    due = Day.today()
      .plus(span.days(int(db.settings(c).loan_days)))
      .iso();
  }
  if (yes(due) && due < db.today()) {
    bad('The return date is in the past.', { field: 'due' });
  }
  const loc = c.ref('location_id', 'locations', 'place');
  const r = list_items(c, 'WHERE i.id=?', item_id)[0];
  const mine = c.val('SELECT COALESCE(SUM(reserved),0) FROM bom WHERE item_id=? AND project_id=?', item_id, project_id || 0);
  let warn = '';
  if (r.qty != null && r.reserved - mine > 0 && r.qty - qty < r.reserved - mine) {
    warn = 'Heads up: some of these were reserved for another project.';
  }
  [it, batch] = do_take(c, item_id, qty, {
    borrow,
    location_id: loc,
    bin_: yes(loc) ? (c.body.bin ?? null) : null,
    project_id,
    person: c.text('person', 'Borrower'),
    due: yes(borrow) ? due : null,
    note: c.text('note', 'Note', { max: 500 }),
  });
  const proj = yes(project_id) ? c.val('SELECT name FROM projects WHERE id=?', project_id) : null;
  const verb = yes(borrow) ? 'borrowed' : 'took';
  c.log(verb, 'item', item_id, `${c.user.name} ${verb} ${fmt(qty)} × ${it.name}` + (yes(proj) ? ` for ${proj}` : ''));
  const after = item_full(c, item_id);
  if (['low', 'out'].includes(after.state) && r.state === 'ok') {
    admins = c.all("SELECT id FROM users WHERE role IN('lead','admin') AND active=1").map(u => u.id);
    c.notify(admins, `${it.name} is ${after.state === 'out' ? 'out of stock' : 'running low'} (${fmt(after.qty)} left)`, `/items/${item_id}`);
  }
  return { item: after, batch, warning: warn, due: yes(borrow) ? due : null };
}
api('POST', '/api/stock/take', 'stock.use', take);

/** Put stock in. Anyone may put unused parts back; new stock needs staff. */
export function add(c) {
  let home;
  const reason = c.pick('reason', ['putback', 'restock', 'found'], 'restock');
  if (reason !== 'putback') {
    c.need('stock.receive');
  }
  const item_id = c.ref('item_id', 'items', 'item', true);
  const qty = c.qty();
  const it = c.get('items', item_id, 'item');
  let loc = c.ref('location_id', 'locations', 'place');
  let bin = c.text('bin', 'Drawer', { max: 40 });
  if (!yes(loc)) {
    home = c.one('SELECT * FROM stock WHERE item_id=? ORDER BY qty DESC LIMIT 1', item_id);
    if (!yes(home)) {
      bad('Choose where these go.', { field: 'location_id' });
    }
    [loc, bin] = [home.location_id, home.bin];
  }
  const batch = token(6);
  const project_id = c.ref('project_id', 'projects', 'project');
  shift(c, item_id, loc, bin, qty, reason, undefined, { note: c.text('note', 'Note', { max: 500 }), project_id, batch });
  c.log('added', 'item', item_id, `${fmt(qty)} × ${it.name} added (${reason})`);
  return { item: item_full(c, item_id), batch };
}
api('POST', '/api/stock/add', 'stock.use', add);

export function move(c) {
  const item_id = c.ref('item_id', 'items', 'item', true);
  const qty = c.qty();
  const src = c.get('stock', c.num('stock_id', 'From', { required: true, whole: true }), 'stock line');
  if (src.item_id !== item_id) {
    bad('That place belongs to another item.');
  }
  const to = c.ref('location_id', 'locations', 'place', true);
  const bin = c.text('bin', 'Drawer', { max: 40 });
  if (to === src.location_id && bin === src.bin) {
    bad("That's where it already is.");
  }
  const batch = token(6);
  shift(c, item_id, src.location_id, src.bin, -qty, 'move', undefined, { batch });
  shift(c, item_id, to, bin, qty, 'move', undefined, { batch });
  c.log('moved', 'item', item_id, `Moved ${fmt(qty)} to ${c.val('SELECT name FROM locations WHERE id=?', to)}`);
  return { item: item_full(c, item_id), batch };
}
api('POST', '/api/stock/move', 'stock.receive', move);

/** Correct a figure after looking. Blank means 'not counted'. */
export function set_qty(c) {
  const item_id = c.ref('item_id', 'items', 'item', true);
  const loc = c.ref('location_id', 'locations', 'place', true);
  const bin = c.text('bin', 'Drawer', { max: 40 });
  const qty = c.num('qty', 'Quantity', { min: 0 });
  shift(c, item_id, loc, bin, qty, 'count', true, { note: c.text('note', 'Reason', { max: 300 }) });
  c.log(
    'counted',
    'item',
    item_id,
    `${c.val('SELECT name FROM items WHERE id=?', item_id)} set to ${fmt(qty)} at ${c.val('SELECT name FROM locations WHERE id=?', loc)}`,
  );
  return { item: item_full(c, item_id) };
}
api('POST', '/api/stock/set', 'stock.adjust', set_qty);

export function stock_del(c, id) {
  const s = c.get('stock', id, 'stock line');
  if (s.qty) {
    bad('Move or zero this stock first.');
  }
  if (c.val('SELECT 1 FROM loans WHERE item_id=? AND location_id=? AND bin=? AND closed_at IS NULL', s.item_id, s.location_id, s.bin)) {
    bad('Something from this place is still on loan.');
  }
  c.run('DELETE FROM stock WHERE id=?', id);
  c.log('removed', 'item', s.item_id, 'Removed an empty place');
  return { item: item_full(c, s.item_id) };
}
api('DELETE', '/api/stock/{id}', 'stock.adjust', stock_del);

/** Reverse your own last action within 15 minutes. The original stays in history. */
export function undo(c) {
  let ln;
  const batch = c.text('batch', undefined, { required: true, max: 20 });
  const ms = c.all('SELECT * FROM moves WHERE batch=? AND undone=0', batch);
  if (!yes(ms)) {
    bad('Nothing left to undo.');
  }
  if (ms[0].user_id !== c.user.id && !['lead', 'admin'].includes(c.user.role)) {
    throw new ApiError(403, 'Only the person who did this can undo it.');
  }
  if (!['use', 'borrow', 'putback', 'restock', 'found', 'move', 'kit'].includes(ms[0].reason)) {
    bad("That kind of change can't be undone here. Correct the count instead.");
  }
  const boss = ['lead', 'admin'].includes(c.user.role);
  if (Stamp.parse(ms[0].ts) < Stamp.now().plus(-(boss ? span.days(30) : span.minutes(15)))) {
    bad(boss ? 'That was more than 30 days ago. Correct the count instead.' : 'Undo works for 15 minutes. Ask an admin, or correct the count.');
  }
  for (const m of [...list(ms)].reverse()) {
    if (m.loan_id) {
      ln = c.get('loans', m.loan_id, 'loan');
      if (yes(ln.returned) || yes(ln.lost)) {
        bad('Part of this was already returned.');
      }
      c.update('loans', ln.id, { closed_at: db.now(), returned: ln.qty, note: (ln.note + ' (undone)').trim() });
    }
    shift(c, m.item_id, m.location_id, m.bin, -m.delta, 'undo', undefined, { project_id: m.project_id, note: 'Undo' });
    if (m.project_id && m.delta < 0) {
      c.run('UPDATE bom SET issued=MAX(0,issued+?) WHERE project_id=? AND item_id=?', m.delta, m.project_id, m.item_id);
    }
    c.run('UPDATE moves SET undone=1 WHERE id=?', m.id);
  }
  c.log('undid', 'item', ms[0].item_id, 'Undid the last stock change');
  return { ok: true };
}
api('POST', '/api/moves/undo', 'stock.use', undo);

// ---------------------------------------------------------------------- loans
export function open_loans(c, where = '', ...a) {
  const out = c.all(
    `SELECT l.*, l.qty-l.returned-l.lost AS left, i.name AS item, i.code, i.unit, u.name AS who, p.name AS project, lo.name AS location
        FROM loans l JOIN items i ON i.id=l.item_id JOIN users u ON u.id=l.user_id LEFT JOIN projects p ON p.id=l.project_id
        JOIN locations lo ON lo.id=l.location_id WHERE l.closed_at IS NULL ` +
      where +
      " ORDER BY COALESCE(l.due,'9999'), l.id",
    ...list(a),
  );
  const t = Day.today();
  for (const r of list(out)) {
    r.late = r.due ? Math.max(0, Math.floor((t - Day.parse(r.due)) / DAY)) : 0;
  }
  return out;
}

export function loans(c) {
  return yes(c.query.mine ?? null) ? open_loans(c, 'AND l.user_id=?', c.user.id) : open_loans(c);
}
api('GET', '/api/loans', 'view', loans);

export function loan_return(c, id) {
  let t;
  const ln = c.get('loans', id, 'loan');
  const left = round(ln.qty - ln.returned - ln.lost, 3);
  if (ln.closed_at || left <= 0) {
    bad('This was already returned.');
  }
  const qty = c.num('qty', 'Quantity', { min: 0, default: left });
  if (qty <= 0 || qty > left) {
    bad(`Enter a number up to ${fmt(left)}.`, { field: 'qty' });
  }
  const how = c.pick('condition', ['ok', 'damaged', 'lost'], 'ok');
  const note = c.text('note', 'Note', { max: 500 });
  const it = c.get('items', ln.item_id, 'item');
  if (how === 'ok') {
    shift(c, ln.item_id, ln.location_id, ln.bin, qty, 'return', undefined, { loan_id: id, project_id: ln.project_id, person: ln.person, note });
    c.update('loans', id, { returned: round(ln.returned + qty, 3) });
  } else {
    c.insert('moves', {
      ts: db.now(),
      user_id: c.user.id,
      item_id: ln.item_id,
      location_id: ln.location_id,
      bin: ln.bin,
      delta: 0,
      balance: null,
      reason: how,
      loan_id: id,
      person: ln.person,
      note: (`${fmt(qty)} ${how}. ` + note).trim(),
    });
    c.update('loans', id, { lost: round(ln.lost + qty, 3) });
    t = c.insert('tickets', {
      code: db.next_code(c, 'tickets', 'TKT'),
      item_id: ln.item_id,
      title: `${fmt(qty)} × ${it.name} ${how}`,
      detail: note,
      severity: 'minor',
      by_id: c.user.id,
      created: db.now(),
    });
    c.log('opened', 'ticket', t, `${fmt(qty)} × ${it.name} came back ${how}`);
  }
  if (qty >= left) {
    c.update('loans', id, { closed_at: db.now() });
  }
  c.log('returned', 'item', ln.item_id, `${fmt(qty)} × ${it.name} returned (${how})`);
  return { ok: true, left: round(left - qty, 3) };
}
api('POST', '/api/loans/{id}/return', 'stock.use', loan_return);

export function loan_extend(c, id) {
  const ln = c.get('loans', id, 'loan');
  if (ln.user_id !== c.user.id && !can(c.user, 'stock.receive')) {
    throw new ApiError(403, 'Only the borrower or staff can extend this.');
  }
  const due = c.date('due', 'New date', true);
  if (due < db.today()) {
    bad('Pick a date from today onwards.', { field: 'due' });
  }
  c.update('loans', id, { due });
  c.log('extended', 'item', ln.item_id, `Loan extended to ${due}`);
  return { ok: true };
}
api('POST', '/api/loans/{id}/extend', 'stock.use', loan_extend);

// ------------------------------------------------------------------ locations
export function locations(c) {
  return c.all(`SELECT l.*, (SELECT COUNT(DISTINCT item_id) FROM stock s WHERE s.location_id=l.id) AS items,
        (SELECT COUNT(*) FROM stock s WHERE s.location_id=l.id AND s.qty IS NULL) AS uncounted, (SELECT COUNT(*) FROM machines m WHERE m.location_id=l.id AND m.status<>'retired') AS machines
        FROM locations l WHERE l.active=1 ORDER BY l.zone COLLATE NOCASE, l.name COLLATE NOCASE`);
}
api('GET', '/api/locations', 'view', locations);

export function location(c, id) {
  const r = c.get('locations', id, 'place');
  r.stock = c.all(
    "SELECT s.*, i.name, i.code, i.unit, i.kind FROM stock s JOIN items i ON i.id=s.item_id WHERE s.location_id=? AND i.status='active' ORDER BY CAST(s.bin AS INTEGER), s.bin, i.name",
    id,
  );
  r.machines = c.all("SELECT id,name,code,status FROM machines WHERE location_id=? AND status<>'retired'", id);
  return r;
}
api('GET', '/api/locations/{id}', 'view', location);

export function location_add(c) {
  const name = c.text('name', 'Name', { required: true, max: 80 });
  if (c.val('SELECT 1 FROM locations WHERE name=?', name)) {
    bad('That place already exists.', { field: 'name' });
  }
  const id_ = c.insert('locations', { name, zone: c.text('zone', 'Area', { max: 60 }), note: c.text('note', 'Note', { max: 300 }) });
  c.log('created', 'location', id_, `Added place ${name}`);
  return { id: id_, name };
}
api('POST', '/api/locations', 'item.edit', location_add);

export function location_edit(c, id) {
  const old = c.get('locations', id, 'place');
  const data = collect(
    c,
    {
      name: c => c.text('name', 'Name', { required: true, max: 80 }),
      zone: c => c.text('zone', 'Area', { max: 60 }),
      note: c => c.text('note', 'Note', { max: 300 }),
      active: c => c.flag('active'),
    },
    true,
  );
  if ((data.active ?? null) === 0 && c.val('SELECT 1 FROM stock WHERE location_id=?', id)) {
    bad('Move everything out of this place first.');
  }
  if (has(data, 'name') && c.val('SELECT 1 FROM locations WHERE name=? AND id<>?', data.name, id)) {
    bad('Another place already has that name.', { field: 'name' });
  }
  c.update('locations', id, data);
  c.log('changed', 'location', id, `Edited place ${old.name}`);
  return { ok: true };
}
api('PATCH', '/api/locations/{id}', 'item.edit', location_edit);

// ----------------------------------------------------------------------- kits
/** How many full kits can be made today, and what stops the next one. */
export function kit_state(c, k) {
  k.lines = c.all(
    `SELECT kl.*, i.name AS item, i.code, i.unit, (SELECT SUM(qty) FROM stock s WHERE s.item_id=kl.item_id) AS have,
        (SELECT COUNT(*) FROM stock s WHERE s.item_id=kl.item_id AND qty IS NULL) AS uncounted
        FROM kit_lines kl LEFT JOIN items i ON i.id=kl.item_id WHERE kl.kit_id=? ORDER BY kl.id`,
    k.id,
  );
  let [can_make, limit, unknown] = [null, '', []];
  for (const ln of list(k.lines)) {
    if (!ln.item_id || ln.have == null) {
      unknown.push(ln.label);
      ln.makes = null;
      continue;
    }
    ln.makes = ln.qty ? int(Math.floor((ln.have || 0) / ln.qty)) : null;
    if (ln.makes != null && (can_make == null || ln.makes < can_make)) {
      [can_make, limit] = [ln.makes, ln.label];
    }
  }
  [k.makes, k.limit, k.unknown] = [can_make, limit, unknown];
  return k;
}

export function kits(c) {
  return c.all('SELECT * FROM kits WHERE active=1 ORDER BY audience, name').map(k => kit_state(c, k));
}
api('GET', '/api/kits', 'view', kits);

export function kit(c, id) {
  const k = kit_state(c, c.get('kits', id, 'kit'));
  k.runs = c.all('SELECT r.*, u.name AS who FROM kit_runs r JOIN users u ON u.id=r.user_id WHERE kit_id=? ORDER BY r.id DESC LIMIT 20', id);
  return k;
}
api('GET', '/api/kits/{id}', 'view', kit);

export function save_kit_lines(c, kit_id) {
  let item_id, label;
  const lines = c.body.lines ?? null;
  if (!Array.isArray(lines) || len(lines) > 100) {
    bad('Add the things that go in this kit.');
  }
  c.run('DELETE FROM kit_lines WHERE kit_id=?', kit_id);
  const main = c.body;
  for (const ln of list(lines)) {
    c.body = isDict(ln) ? ln : {};
    item_id = c.ref('item_id', 'items', 'item');
    label = c.text('label', 'Item name', { max: 160 }) || (yes(item_id) ? c.val('SELECT name FROM items WHERE id=?', item_id) : '');
    if (!yes(label)) {
      bad('Every kit line needs a name.');
    }
    c.insert('kit_lines', { kit_id, item_id, label, qty: c.qty(undefined, `Quantity for ${label}`), reusable: c.flag('reusable') });
  }
  c.body = main;
}

export const KIT = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  audience: c => c.text('audience', 'For', { max: 60 }),
  serves: c => c.num('serves', 'Serves', { min: 1, default: 1, whole: true }),
  description: c => c.text('description', undefined, { max: 2000 }),
  active: c => c.flag('active', 1),
};

export function kit_add(c) {
  const data = collect(c, KIT, false);
  const id_ = c.insert('kits', { code: db.next_code(c, 'kits', 'SET'), ...data });
  save_kit_lines(c, id_);
  c.log('created', 'kit', id_, `Created kit ${data.name}`);
  return kit(c, id_);
}
api('POST', '/api/kits', 'kit.edit', kit_add);

export function kit_edit(c, id) {
  const old = c.get('kits', id, 'kit');
  c.update('kits', id, collect(c, KIT, true));
  if (has(c.body, 'lines')) {
    save_kit_lines(c, id);
  }
  c.log('changed', 'kit', id, `Edited kit ${old.name}`);
  return kit(c, id);
}
api('PATCH', '/api/kits/{id}', 'kit.edit', kit_edit);

/** Take N kits at once. Reusable parts become loans, the rest are used up. */
export function kit_use(c, id) {
  const k = kit_state(c, c.get('kits', id, 'kit'));
  const n = c.num('times', 'How many kits', { required: true, min: 1, max: 1000, whole: true });
  const skip = new Set(list((c.body.skip ?? null) || []));
  const short = list(k.lines)
    .filter(ln => ln.item_id && !has(skip, ln.id) && ln.have != null && !ln.uncounted && ln.have < ln.qty * n)
    .map(ln => `${ln.label} (need ${fmt(ln.qty * n)}, have ${fmt(ln.have)})`);
  if (yes(short)) {
    throw new ApiError(409, 'Not enough for this many kits: ' + list(short).join('; '), {
      short: list(k.lines)
        .filter(ln => ln.have != null && ln.have < ln.qty * n)
        .map(ln => ln.id),
    });
  }
  const run = c.insert('kit_runs', { kit_id: id, times: n, ts: db.now(), user_id: c.user.id, note: c.text('note', undefined, { max: 300 }) });
  let [batch, done] = [token(6), 0];
  const due = c.date('due') || db.today();
  for (const ln of list(k.lines)) {
    if (ln.item_id && !has(skip, ln.id)) {
      do_take(c, ln.item_id, round(ln.qty * n, 3), {
        borrow: !!ln.reusable,
        due: ln.reusable ? due : null,
        note: `Kit: ${k.name}`,
        batch,
        kit_run_id: run,
        reason: ln.reusable ? null : 'kit',
      });
      done += 1;
    }
  }
  c.log('used', 'kit', id, `Took ${n} × ${k.name} kit`);
  return {
    ok: true,
    batch,
    taken: done,
    unlinked: list(k.lines)
      .filter(ln => !ln.item_id)
      .map(ln => ln.label),
  };
}
api('POST', '/api/kits/{id}/use', 'kit.use', kit_use);

// --------------------------------------------------------------------- counts
export function stocktakes(c) {
  return c.all(`SELECT s.*, l.name AS location, u.name AS who, (SELECT COUNT(*) FROM counts WHERE stocktake_id=s.id) AS lines,
        (SELECT COUNT(*) FROM counts WHERE stocktake_id=s.id AND ts IS NOT NULL) AS counted FROM stocktakes s
        LEFT JOIN locations l ON l.id=s.location_id LEFT JOIN users u ON u.id=s.created_by ORDER BY s.status='open' DESC, s.id DESC LIMIT 40`);
}
api('GET', '/api/stocktakes', 'view', stocktakes);

export function stocktake(c, id) {
  const s = c.get('stocktakes', id, 'count');
  s.location = s.location_id ? c.val('SELECT name FROM locations WHERE id=?', s.location_id) : 'Whole lab';
  s.lines = c.all(
    `SELECT n.*, i.name, i.code, i.unit, i.cost, l.name AS location, k.bin, k.qty AS now_qty, u.name AS who FROM counts n JOIN stock k ON k.id=n.stock_id
        JOIN items i ON i.id=k.item_id JOIN locations l ON l.id=k.location_id LEFT JOIN users u ON u.id=n.user_id WHERE n.stocktake_id=? ORDER BY l.name, CAST(k.bin AS INTEGER), k.bin, i.name`,
    id,
  );
  return s;
}
api('GET', '/api/stocktakes/{id}', 'view', stocktake);

export function stocktake_new(c) {
  const loc = c.ref('location_id', 'locations', 'place');
  if (c.val("SELECT 1 FROM stocktakes WHERE status='open' AND COALESCE(location_id,0)=?", loc || 0)) {
    bad('A count for this place is already open.');
  }
  const name = yes(loc) ? c.val('SELECT name FROM locations WHERE id=?', loc) : 'Whole lab';
  const id_ = c.insert('stocktakes', {
    title: c.text('title', undefined, { max: 100 }) || `${name}, ${Stamp.now().short.slice(4)}`,
    location_id: loc,
    created_by: c.user.id,
    created: db.now(),
  });
  const [where, args] = yes(loc) ? ['AND s.location_id=?', [loc]] : ['', []];
  c.run(
    "INSERT INTO counts(stocktake_id,stock_id,expected) SELECT ?,s.id,s.qty FROM stock s JOIN items i ON i.id=s.item_id WHERE i.status='active' " +
      where,
    id_,
    ...list(args),
  );
  if (!c.val('SELECT COUNT(*) FROM counts WHERE stocktake_id=?', id_)) {
    bad("There's nothing recorded in this place to count.");
  }
  c.log('started', 'stocktake', id_, `Started counting ${name}`);
  return stocktake(c, id_);
}
api('POST', '/api/stocktakes', 'stocktake', stocktake_new);

export function stocktake_count(c, id) {
  if (c.get('stocktakes', id, 'count').status !== 'open') {
    bad('This count is closed.');
  }
  const line = c.get('counts', c.num('line_id', 'Line', { required: true, whole: true }), 'line');
  if (line.stocktake_id !== id) {
    bad('That line is from another count.');
  }
  const qty = c.num('qty', 'Count', { min: 0 });
  c.update('counts', line.id, {
    counted: qty,
    user_id: qty != null ? c.user.id : null,
    ts: qty != null ? db.now() : null,
    expected: c.val('SELECT qty FROM stock WHERE id=?', line.stock_id),
  });
  return { ok: true };
}
api('POST', '/api/stocktakes/{id}/count', 'count', stocktake_count);

export function stocktake_close(c, id) {
  let st, drift, new_;
  const s = stocktake(c, id);
  if (s.status !== 'open') {
    bad('This count is already closed.');
  }
  if (c.pick('action', ['apply', 'cancel']) === 'cancel') {
    c.update('stocktakes', id, { status: 'cancelled', closed: db.now() });
    c.log('cancelled', 'stocktake', id, `Cancelled count ${s.title}`);
    return { ok: true, changed: 0 };
  }
  let changed = 0;
  for (const ln of list(s.lines)) {
    if (ln.ts == null) {
      continue;
    }
    st = c.get('stock', ln.stock_id, 'stock line');
    drift = st.qty != null && ln.expected != null ? st.qty - ln.expected : 0;
    new_ = Math.max(0, round(ln.counted + drift, 3));
    if (new_ !== st.qty) {
      changed += 1;
    }
    shift(c, st.item_id, st.location_id, st.bin, new_, 'count', true, { note: s.title });
  }
  c.update('stocktakes', id, { status: 'applied', closed: db.now() });
  c.log('applied', 'stocktake', id, `Applied count ${s.title}: ${changed} corrections`);
  return { ok: true, changed };
}
api('POST', '/api/stocktakes/{id}/close', 'stocktake', stocktake_close);

// ------------------------------------------------------------------- forecast
/** Usage rate from real movements. Says nothing when there is too little history. */
export function forecast(c, r, days = 90) {
  const since = Stamp.now().plus(-span.days(days)).iso();
  const first = c.val("SELECT MIN(ts) FROM moves WHERE item_id=? AND reason IN('use','kit','lost','damaged') AND undone=0", r.id);
  const used = -(c.val("SELECT SUM(delta) FROM moves WHERE item_id=? AND ts>=? AND reason IN('use','kit') AND undone=0", r.id, since) || 0);
  const n = c.val("SELECT COUNT(*) FROM moves WHERE item_id=? AND ts>=? AND reason IN('use','kit') AND undone=0", r.id, since);
  if (n < 3 || used <= 0) {
    return { per_week: null, days_left: null, suggest: null };
  }
  const window = Math.max(7, Math.min(days, Math.floor((Stamp.now() - Stamp.parse(first)) / DAY) || 1));
  const rate = used / window;
  const lead = int(db.settings(c).lead_days);
  const left = r.qty != null ? int((r.qty || 0) / rate) : null;
  const level = round(rate * (lead + 7)) || 1;
  return { per_week: round(rate * 7, 1), days_left: left, suggest: level };
}

/** What to buy, and why. Low stock, forecast to run out, or short for a project. */
export function reorder(c) {
  let need, why, buy, f;
  const lead = int(db.settings(c).lead_days);
  const on_order = Object.fromEntries(
    c
      .all(
        `SELECT item_id, SUM(qty-received) q FROM req_lines rl JOIN reqs r ON r.id=rl.req_id
        WHERE r.status IN('draft','submitted','approved','ordered') AND item_id IS NOT NULL GROUP BY item_id`,
      )
      .map(r => [r.item_id, r.q]),
  );
  const out = [];
  for (const r of list_items(c, "WHERE i.status='active'")) {
    if (r.qty == null) {
      continue;
    }
    need = c.val(
      "SELECT COALESCE(SUM(MAX(0,b.qty-b.issued)),0) FROM bom b JOIN projects p ON p.id=b.project_id WHERE b.item_id=? AND p.status='active'",
      r.id,
    );
    [why, buy] = [[], 0];
    if (['low', 'out'].includes(r.state)) {
      why.push(r.state === 'out' ? 'Out of stock' : `At or below ${fmt(r.min_qty)}`);
      buy = Math.max(r.min_qty * 2 - r.qty, 1);
    }
    f = forecast(c, r);
    if (f.days_left != null && f.days_left <= lead && !r.returnable) {
      why.push(`Runs out in about ${f.days_left} days`);
      buy = Math.max(buy, round((f.per_week / 7) * (lead + 30) - r.qty));
    }
    if (need > r.qty && !r.uncounted) {
      why.push(`Projects still need ${fmt(need)}`);
      buy = Math.max(buy, need - r.qty);
    }
    if (yes(why) && !(r.state === 'out' && !r.min_qty && !yes(need) && f.days_left == null)) {
      out.push({
        id: r.id,
        code: r.code,
        name: r.name,
        qty: r.qty,
        unit: r.unit,
        why,
        buy: round(Math.max(1, buy)),
        on_order: on_order[r.id] ?? 0,
        cost: r.cost,
        vendor: r.vendor,
      });
    }
  }
  return sorted(list(out), x => [x.on_order > 0, -len(x.why), x.name]);
}
api('GET', '/api/reorder', 'view', reorder);

// --------------------------------------------------------------- requisitions
export const REQ_FLOW = {
  draft: ['submitted'],
  submitted: ['approved', 'rejected', 'draft'],
  approved: ['ordered', 'rejected'],
  ordered: ['received'],
  rejected: ['draft'],
  received: [],
};

export function req_full(c, id_) {
  const r = c.one(
    `SELECT r.*, u.name AS who, d.name AS decider, p.name AS project, g.name AS program FROM reqs r LEFT JOIN users u ON u.id=r.by_id LEFT JOIN users d ON d.id=r.decided_by
        LEFT JOIN projects p ON p.id=r.project_id LEFT JOIN programs g ON g.id=COALESCE(r.program_id,p.program_id) WHERE r.id=?`,
    id_,
  );
  if (!yes(r)) {
    throw new ApiError(404, 'That request no longer exists.');
  }
  r.lines = c.all('SELECT rl.*, i.code, i.unit FROM req_lines rl LEFT JOIN items i ON i.id=rl.item_id WHERE req_id=? ORDER BY rl.id', id_);
  r.total = round(sum(list(r.lines).map(ln => (ln.cost || 0) * ln.qty)), 2);
  r.unpriced = sum(
    list(r.lines)
      .filter(ln => ln.cost == null)
      .map(ln => 1),
  );
  r.can_approve = may_approve(c, r);
  return r;
}

export function may_approve(c, r) {
  if (c.user.role === 'lead') {
    return true;
  }
  const limit = float(db.settings(c).admin_limit || 0);
  return c.user.role === 'admin' && limit > 0 && r.total <= limit && !yes(r.unpriced) && r.by_id !== c.user.id;
}

export function reqs(c) {
  return c
    .all(
      "SELECT id FROM reqs ORDER BY CASE status WHEN 'submitted' THEN 0 WHEN 'approved' THEN 1 WHEN 'ordered' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END, id DESC LIMIT 200",
    )
    .map(r => req_full(c, r.id));
}
api('GET', '/api/reqs', 'view', reqs);

export function req(c, id) {
  return req_full(c, id);
}
api('GET', '/api/reqs/{id}', 'view', req);

export function save_req_lines(c, req_id) {
  let item_id, label;
  const lines = c.body.lines ?? null;
  if (!Array.isArray(lines) || !yes(lines) || len(lines) > 200) {
    bad('Add at least one thing to buy.');
  }
  c.run('DELETE FROM req_lines WHERE req_id=?', req_id);
  const main = c.body;
  for (const ln of list(lines)) {
    c.body = isDict(ln) ? ln : {};
    item_id = c.ref('item_id', 'items', 'item');
    label = c.text('label', 'Item', { max: 160 }) || (yes(item_id) ? c.val('SELECT name FROM items WHERE id=?', item_id) : '');
    if (!yes(label)) {
      bad('Every line needs a name.');
    }
    c.insert('req_lines', {
      req_id,
      item_id,
      label,
      qty: c.qty(undefined, `Quantity for ${label}`),
      cost: c.num('cost', 'Cost', { min: 0 }),
      vendor: c.text('vendor', undefined, { max: 120 }),
    });
  }
  c.body = main;
}

export function req_add(c) {
  const id_ = c.insert('reqs', {
    code: db.next_code(c, 'reqs', 'REQ'),
    title: c.text('title', 'Title', { max: 120 }) || 'Lab supplies',
    by_id: c.user.id,
    project_id: c.ref('project_id', 'projects', 'project'),
    program_id: c.ref('program_id', 'programs', 'program'),
    needed: c.date('needed'),
    note: c.text('note', undefined, { max: 1000 }),
    created: db.now(),
    updated: db.now(),
  });
  save_req_lines(c, id_);
  c.log('created', 'req', id_, `Drafted request ${c.val('SELECT title FROM reqs WHERE id=?', id_)}`);
  return req_full(c, id_);
}
api('POST', '/api/reqs', 'req.new', req_add);

export function req_edit(c, id) {
  const r = c.get('reqs', id, 'request');
  if (r.status !== 'draft') {
    bad('Only drafts can be edited. Send it back to draft first.');
  }
  if (r.by_id !== c.user.id) {
    c.need('req.submit');
  }
  const data = collect(
    c,
    {
      title: c => c.text('title', 'Title', { required: true, max: 120 }),
      needed: c => c.date('needed'),
      note: c => c.text('note', undefined, { max: 1000 }),
      project_id: c => c.ref('project_id', 'projects', 'project'),
      program_id: c => c.ref('program_id', 'programs', 'program'),
    },
    true,
  );
  c.update('reqs', id, { updated: db.now(), ...data });
  if (has(c.body, 'lines')) {
    save_req_lines(c, id);
  }
  c.log('changed', 'req', id, `Edited request ${r.code}`);
  return req_full(c, id);
}
api('PATCH', '/api/reqs/{id}', 'req.new', req_edit);

export function req_status(c, id) {
  const r = req_full(c, id);
  const to = c.body.to ?? null;
  if (!has(REQ_FLOW[r.status], to) || to === 'received') {
    bad(`A ${r.status} request can't become ${to}.`);
  }
  const why = c.text('note', undefined, { max: 500 });
  const data = { status: to, updated: db.now() };
  if (['approved', 'rejected'].includes(to)) {
    if (!may_approve(c, r)) {
      throw new ApiError(403, 'Only the lead can decide this one.');
    }
    if (to === 'rejected' && !yes(why)) {
      bad('Say why, so the team can learn from it.', { field: 'note' });
    }
    Object.assign(data, { decided_by: c.user.id, decision: why });
  }
  c.update('reqs', id, data);
  c.log(to, 'req', id, `${r.code} ${r.title}: ${to}` + (yes(why) ? ` (${why})` : ''));
  if (to === 'submitted') {
    c.notify(
      c.all("SELECT id FROM users WHERE role='lead' AND active=1").map(u => u.id),
      `${r.code} ${r.title} needs your approval`,
      `/buying/${id}`,
    );
  } else {
    c.notify([r.by_id], `${r.code} ${r.title} is now ${to}`, `/buying/${id}`);
  }
  return req_full(c, id);
}
api('POST', '/api/reqs/{id}/status', 'req.submit', req_status);

/** Book deliveries straight into stock, in full or in parts. */
export function req_receive(c, id) {
  let qty, ln, loc, bin, home;
  const r = req_full(c, id);
  if (r.status !== 'ordered') {
    bad('Only ordered requests can be received.');
  }
  const got = c.body.lines ?? null;
  if (!Array.isArray(got) || !yes(got)) {
    bad('Say what arrived.');
  }
  const main = c.body;
  for (const g of list(got)) {
    c.body = isDict(g) ? g : {};
    qty = c.num('qty', 'Quantity', { min: 0, default: 0 });
    if (!yes(qty)) {
      continue;
    }
    ln = list(r.lines).find(x => x.id === (c.body.id ?? null)) ?? null;
    if (!yes(ln)) {
      bad("That line isn't in this request.");
    }
    if (ln.item_id) {
      loc = c.ref('location_id', 'locations', 'place');
      bin = c.text('bin', undefined, { max: 40 });
      if (!yes(loc)) {
        home = c.one('SELECT * FROM stock WHERE item_id=? ORDER BY qty DESC LIMIT 1', ln.item_id);
        if (!yes(home)) {
          bad(`Choose where ${ln.label} goes.`);
        }
        [loc, bin] = [home.location_id, home.bin];
      }
      shift(c, ln.item_id, loc, bin, qty, 'restock', undefined, { note: r.code });
      if (ln.cost != null) {
        c.update('items', ln.item_id, { cost: ln.cost });
      }
    }
    c.update('req_lines', ln.id, { received: round(ln.received + qty, 3) });
  }
  c.body = main;
  if (!c.val('SELECT 1 FROM req_lines WHERE req_id=? AND received<qty', id) || c.flag('finish')) {
    c.update('reqs', id, { status: 'received', updated: db.now() });
  }
  c.log('received', 'req', id, `Delivery booked in for ${r.code}`);
  c.notify([r.by_id], `${r.code} ${r.title}: delivery booked in`, `/buying/${id}`);
  return req_full(c, id);
}
api('POST', '/api/reqs/{id}/receive', 'stock.receive', req_receive);
