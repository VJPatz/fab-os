// Putting mistakes right. Wrong records can be deleted while nothing depends on them; after that they are closed or retired, so history stays true.
import * as db from './db.js';
import { ApiError, api, bad, can } from './core.js';
import { dropBlob } from './backup.js';
import { may_edit } from './work.js';
import { runs } from './programs.js';

const stop = m => { throw new ApiError(409, m); };
const admin = c => can(c.user, 'item.edit');
/** Notes and files hang off a record by name, so they have to be cleared by hand. */
function wipe(c, entity, id) {
  c.run('DELETE FROM notes WHERE entity=? AND entity_id=?', entity, id);
  for (const f of c.all('SELECT id,path FROM files WHERE entity=? AND entity_id=?', entity, id)) { dropBlob(c, f.path); c.run('DELETE FROM files WHERE id=?', f.id); }
}
const gone = (c, table, entity, x) => { wipe(c, entity, x.id); c.run(`DELETE FROM ${table} WHERE id=?`, x.id); c.log('deleted', entity, x.id, `Deleted ${entity} “${x.name || x.title}”`); return { ok: true }; };

api('DELETE', '/api/programs/{id}', 'program.edit', (c, id) => {
  const g = c.get('programs', id, 'program');
  if (c.user.role !== 'lead' && c.val('SELECT 1 FROM attendance a JOIN meets m ON m.id=a.meet_id WHERE m.program_id=? LIMIT 1', id)) stop('This program has attendance on record, so only the lead can delete it. You can set it to Finished instead.');
  for (const t of ['projects', 'reqs', 'ventures']) c.run(`UPDATE ${t} SET program_id=NULL WHERE program_id=?`, id);
  for (const p of c.all('SELECT id FROM people WHERE program_id=?', id)) wipe(c, 'person', p.id);
  for (const m of c.all('SELECT id FROM meets WHERE program_id=?', id)) wipe(c, 'meet', m.id);
  return gone(c, 'programs', 'program', g);
});
api('DELETE', '/api/projects/{id}', 'view', (c, id) => {
  const p = c.get('projects', id, 'project');
  if (!admin(c) && !(may_edit(c, p) && p.owner_id === c.user.id)) throw new ApiError(403, 'Only the project’s owner or an admin can delete it.');
  if (['moves', 'loans', 'bookings'].some(t => c.val(`SELECT 1 FROM ${t} WHERE project_id=? LIMIT 1`, id))) stop('Parts or machine time are logged against this project. Archive it instead, so those records stay true.');
  for (const t of ['people', 'articles', 'reqs']) c.run(`UPDATE ${t} SET project_id=NULL WHERE project_id=?`, id);
  return gone(c, 'projects', 'project', p);
});
/** One session, or it and every later one with the same title that hasn't happened: a wrong weekly series goes in one step. */
api('DELETE', '/api/meets/{id}', 'program.run', (c, id) => {
  const m = c.get('meets', id, 'session'), g = c.get('programs', m.program_id, 'program');
  if (c.val('SELECT 1 FROM attendance WHERE meet_id=? LIMIT 1', id) && !runs(c, g)) throw new ApiError(403, 'Attendance is recorded here. An admin or the person running this program can delete it.');
  const all = c.query.later ? c.all("SELECT * FROM meets x WHERE program_id=? AND title=? AND start>=? AND status='planned' AND id<>? AND NOT EXISTS(SELECT 1 FROM attendance WHERE meet_id=x.id)", m.program_id, m.title, m.start, id) : [];
  for (const x of [m, ...all]) gone(c, 'meets', 'meet', x);
  return { ok: true, count: 1 + all.length };
});
api('PATCH', '/api/updates/{id}', 'program.run', (c, id) => {
  const u = c.get('updates', id, 'update'), g = c.get('programs', u.program_id, 'program');
  if (u.user_id !== c.user.id && !can(c.user, 'program.edit')) throw new ApiError(403, 'Only the person who posted this, or an admin, can change it.');
  if (c.flag('remove')) c.run('DELETE FROM updates WHERE id=?', id);
  else {
    const d = {};
    if ('call' in c.body) d.call = c.pick('call', ['good', 'watch', 'risk'], 'good', 'status');
    if ('done' in c.body) d.done = c.text('done', 'What moved', { required: true, max: 2000 });
    if ('next' in c.body) d.next = c.text('next', undefined, { max: 2000 });
    if ('win' in c.body) d.win = c.text('win', undefined, { max: 500 });
    c.update('updates', id, d);
  }
  c.log('changed', 'program', g.id, `${g.name}: ${c.flag('remove') ? 'removed' : 'edited'} an update`);
  return { ok: true };
});
api('PATCH', '/api/notes/{id}', 'view', (c, id) => {
  const n = c.get('notes', id, 'note');
  if (n.user_id !== c.user.id) throw new ApiError(403, 'Only the author can change this note.');
  c.update('notes', id, { body: c.text('body', 'Note', { required: true, max: 6000 }) });
  c.log('changed', n.entity, n.entity_id, 'Edited a note');
  return { ok: true };
});

// ------------------------------------------------------------- lab resources
const USED = [['moves', "reason NOT IN('import','opening','count')"], ['loans', '1'], ['bom', '1'], ['kit_lines', '1'], ['req_lines', '1'], ['tickets', '1']];
const item_used = (c, id) => USED.some(([t, w]) => c.val(`SELECT 1 FROM ${t} WHERE item_id=? AND ${w} LIMIT 1`, id));
function drop_item(c, i) {
  c.run('DELETE FROM moves WHERE item_id=?', i.id);
  return gone(c, 'items', 'item', i);
}
api('DELETE', '/api/items/{id}', 'item.edit', (c, id) => {
  const i = c.get('items', id, 'item');
  if (item_used(c, id)) stop('This item has been used, or is part of a kit, project or request. Retire it, or merge it into the right one under Tidy up.');
  return drop_item(c, i);
});
const machine_used = (c, id) => ['bookings', 'services', 'tickets', 'articles'].some(t => c.val(`SELECT 1 FROM ${t} WHERE machine_id=? LIMIT 1`, id));
api('DELETE', '/api/machines/{id}', 'machine.edit', (c, id) => {
  const m = c.get('machines', id, 'machine');
  if (machine_used(c, id)) stop('This machine has bookings, repairs or problems on record. Retire it instead.');
  return gone(c, 'machines', 'machine', m);
});
/** Take back the last spreadsheet import. Anything already in use stays, and is counted. */
api('POST', '/api/import/undo', 'import', c => {
  const last = JSON.parse(c.val("SELECT value FROM meta WHERE key='last_import'") || 'null');
  if (!last) bad('There is no import to undo.');
  const out = { items: 0, kits: 0, machines: 0, kept: 0 };
  for (const id of last.kits) {
    const k = c.one('SELECT * FROM kits WHERE id=?', id);
    if (!k) continue;
    if (c.val('SELECT 1 FROM kit_runs WHERE kit_id=? LIMIT 1', id) || c.val('SELECT 1 FROM meets WHERE kit_id=? LIMIT 1', id)) { out.kept++; continue; }
    c.run('DELETE FROM kit_lines WHERE kit_id=?', id); c.run('DELETE FROM kits WHERE id=?', id); out.kits++;
  }
  for (const id of last.items) { const i = c.one('SELECT * FROM items WHERE id=?', id); if (!i) continue; if (item_used(c, id)) { out.kept++; continue; } c.run('DELETE FROM moves WHERE item_id=?', id); wipe(c, 'item', id); c.run('DELETE FROM items WHERE id=?', id); out.items++; }
  for (const id of last.machines) { const m = c.one('SELECT * FROM machines WHERE id=?', id); if (!m) continue; if (machine_used(c, id)) { out.kept++; continue; } wipe(c, 'machine', id); c.run('DELETE FROM machines WHERE id=?', id); out.machines++; }
  c.run("DELETE FROM meta WHERE key='last_import'");
  c.log('undid', 'lab', 0, `Undid an import: removed ${out.items} items, ${out.kits} kits and ${out.machines} computers, kept ${out.kept} in use`);
  return out;
});
api('GET', '/api/import/last', 'import', c => { const x = JSON.parse(c.val("SELECT value FROM meta WHERE key='last_import'") || 'null'); return x ? { file: x.file, ts: x.ts, items: x.items.length, kits: x.kits.length, machines: x.machines.length } : {}; });

api('DELETE', '/api/reqs/{id}', 'req.new', (c, id) => {
  const r = c.get('reqs', id, 'request');
  if (r.by_id !== c.user.id) c.need('req.submit');
  if (!['draft', 'rejected'].includes(r.status)) stop('Only drafts and rejected requests can be deleted.');
  return gone(c, 'reqs', 'req', r);
});
api('DELETE', '/api/ventures/{id}', 'venture.decide', (c, id) => {
  const v = c.get('ventures', id, 'idea');
  c.run('UPDATE projects SET venture_id=NULL WHERE venture_id=?', id);
  return gone(c, 'ventures', 'venture', v);
});
/** Deleting a report never puts a machine back in service. Someone has to do that on purpose. */
api('DELETE', '/api/tickets/{id}', 'machine.edit', (c, id) => gone(c, 'tickets', 'ticket', c.get('tickets', id, 'report')));
api('PATCH', '/api/services/{id}', 'service', (c, id) => {
  const s = c.get('services', id, 'entry');
  if (s.user_id !== c.user.id && !can(c.user, 'machine.edit')) throw new ApiError(403, 'Only the person who logged this, or an admin, can change it.');
  if (s.kind === 'status') bad('Status changes are part of the history and stay as they are.');
  if (c.flag('remove')) {
    c.run('DELETE FROM services WHERE id=?', id);
    // the plan falls back to the time before, so a wrong tick doesn't hide a job that's due
    if (s.plan_id) { const p = c.one('SELECT ts,hours FROM services WHERE plan_id=? ORDER BY ts DESC, id DESC LIMIT 1', s.plan_id); c.update('plans', s.plan_id, { last_done: p ? p.ts.slice(0, 10) : null, last_hours: p?.hours ?? 0 }); }
  } else {
    const d = {};
    if ('note' in c.body) d.note = c.text('note', 'What was done', { required: true, max: 2000 });
    if ('cost' in c.body) d.cost = c.num('cost', 'Cost', { min: 0 });
    if ('kind' in c.body) d.kind = c.pick('kind', ['service', 'repair', 'inspection', 'consumable'], 'service');
    c.update('services', id, d);
  }
  c.log('changed', 'machine', s.machine_id, `${c.flag('remove') ? 'Removed' : 'Edited'} a maintenance entry: ${s.note.slice(0, 80)}`);
  return { ok: true };
});
