// SQLite inside one Durable Object: schema, query helpers, activity log.
import { createHash } from 'node:crypto';
import SCHEMA from './schema.sql';
import PROGRAMS from './schema3.sql';
import { Stamp, Day } from './util.js';

export const SCHEMA_VERSION = 3;
export const DEFAULTS = { lab_name: 'My Lab', currency: '₹', loan_days: '7', admin_limit: '0', lead_days: '14', voice_online: '0', open_from: '09:00', open_to: '18:00', label_mode: 'code' };

/** Values SQLite accepts: no undefined, no true/false. */
const bind = a => a.map(v => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));

export class DB {
  constructor(sql) {
    this.sql = sql;
    this.reads = this.writes = 0;
  }
  all(q, ...a) {
    const cur = this.sql.exec(q, ...bind(a)), out = cur.toArray();
    this.reads += cur.rowsRead;
    this.writes += cur.rowsWritten;
    return out;
  }
  one(q, ...a) { return this.all(q, ...a)[0] ?? null; }
  val(q, ...a) { const r = this.one(q, ...a); return r ? Object.values(r)[0] : null; }
}

export function init(db) {
  const made = db.val("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'");
  if (!made) {
    db.all(SCHEMA);
    db.all(PROGRAMS);
    db.all('INSERT INTO meta VALUES(?,?)', 'schema', String(SCHEMA_VERSION));
  } else if (+db.val("SELECT value FROM meta WHERE key='schema'") > SCHEMA_VERSION) throw new Error('This database was made by a newer Fab OS. Deploy the newer version.');
  else if (+db.val("SELECT value FROM meta WHERE key='schema'") === 2) {   // made by version 2: add what programs need, keep everything
    db.all(PROGRAMS);
    db.all("UPDATE meta SET value=? WHERE key='schema'", String(SCHEMA_VERSION));
  }
  for (const [k, v] of Object.entries(DEFAULTS)) if (db.val('SELECT 1 FROM meta WHERE key=?', k) === null) db.all('INSERT INTO meta VALUES(?,?)', k, v);
}

export const now = () => Stamp.now().iso();
export const today = () => Day.today().iso();
export const settings = c => Object.fromEntries(c.all('SELECT key,value FROM meta').map(r => [r.key, r.value]));

export function next_code(c, table, prefix, width = 4) {
  // codes only grow within a kind, so the newest row of that kind holds the highest number
  const last = c.val(`SELECT code FROM ${table} WHERE code>=? AND code<? ORDER BY LENGTH(code) DESC, code DESC LIMIT 1`, prefix + '-', prefix + '.');
  return `${prefix}-${String(last ? +last.slice(prefix.length + 1) + 1 : 1).padStart(width, '0')}`;
}

const digest = (prev, row) => createHash('sha256').update(prev + JSON.stringify(row)).digest('hex');
export function audit(db, user, action, entity, entity_id, summary, ip = '') {
  const prev = db.val('SELECT hash FROM audit ORDER BY id DESC LIMIT 1') || '';
  const row = [now(), user ? user.id : null, user ? user.name : 'System', action, entity, entity_id ?? null, summary, ip];
  db.all('INSERT INTO audit(ts,user_id,who,action,entity,entity_id,summary,ip,prev,hash) VALUES(?,?,?,?,?,?,?,?,?,?)', ...row, prev, digest(prev, row));
}
/** Editing or deleting a past entry breaks the chain. */
export function verify_audit(c) {
  let prev = '';
  for (const r of c.all('SELECT * FROM audit ORDER BY id')) {
    if (r.prev !== prev || r.hash !== digest(prev, [r.ts, r.user_id, r.who, r.action, r.entity, r.entity_id, r.summary, r.ip])) return [false, r.id];
    prev = r.hash;
  }
  return [true, null];
}
