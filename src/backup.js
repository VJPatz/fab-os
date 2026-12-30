// File contents and backups, both kept inside the lab's own database.
import { gunzipSync, gzipSync } from 'node:zlib';
import * as db from './db.js';
import { bad } from './core.js';
import { Stamp } from './util.js';

const PIECE = 1.5 * 2 ** 20, KEEP = 14;
export function putBlob(c, key, data) {
  for (let n = 0, at = 0; at < data.length; n++, at += PIECE) c.run('INSERT INTO blobs VALUES(?,?,?)', key, n, data.slice(at, at + PIECE).buffer);
}
export function getBlob(c, key) {
  const parts = c.all('SELECT data FROM blobs WHERE key=? ORDER BY n', key).map(r => new Uint8Array(r.data));
  if (!parts.length) return null;
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const dropBlob = (c, key) => c.run('DELETE FROM blobs WHERE key=?', key);

// Sign-ins never go into a backup: a stolen copy must not hold a live session.
const SKIP = ['sessions', 'idem', 'throttle', 'blobs', 'backups'];
const tables = c => c.all("SELECT name FROM sqlite_master WHERE type='table'").map(r => r.name).filter(n => /^[a-z_]+$/.test(n) && !n.startsWith('_') && !n.startsWith('sqlite') && !SKIP.includes(n));

export function makeBackup(c, kind) {
  const all = Object.fromEntries(tables(c).map(t => [t, c.all(`SELECT * FROM ${t}`)]));
  const data = new Uint8Array(gzipSync(JSON.stringify({ fabos: db.SCHEMA_VERSION, made: db.now(), tables: all })));
  const name = `fabos-${Stamp.now().iso().replace(/[-:]/g, '').replace('T', '-')}-${kind}.json.gz`;
  dropBlob(c, 'backup:' + name);
  putBlob(c, 'backup:' + name, data);
  c.run('INSERT OR REPLACE INTO backups VALUES(?,?,?)', name, db.now(), data.length);
  for (const { name: old } of c.all("SELECT name FROM backups WHERE name LIKE ? ORDER BY name DESC LIMIT 100 OFFSET ?", `%-${kind}.json.gz`, KEEP)) {
    dropBlob(c, 'backup:' + old);
    c.run('DELETE FROM backups WHERE name=?', old);
  }
  return { name, size: data.length };
}

let checked = '';
/** The first change of each day also saves a copy of everything. */
export function autoBackup(lab, c) {
  const today = db.today();
  if (checked === today) return;
  try {
    const last = c.val("SELECT MAX(ts) FROM backups WHERE name LIKE '%-auto.json.gz'");
    if (!last || last.slice(0, 10) < today) lab.ctx.storage.transactionSync(() => makeBackup(c, 'auto'));
    checked = today;
  } catch (e) { console.error('backup failed', e?.stack || e); }
}

/** Replace everything with a backup. Runs in one transaction: it either all works or nothing changes. */
export function restore(c, bytes) {
  let b;
  try { b = JSON.parse(gunzipSync(bytes, { maxOutputLength: 60 * 2 ** 20 }).toString('utf8')); } catch { bad("That isn't a Fab OS backup, or it's damaged."); }
  if (!b || typeof b.tables !== 'object' || !Array.isArray(b.tables?.users) || !b.tables.users.some(u => u.role === 'lead' && u.active)) bad("That isn't a Fab OS backup, or it's damaged.");
  if (b.fabos > db.SCHEMA_VERSION) bad('That backup is from a newer Fab OS. Deploy the newer version first.');
  makeBackup(c, 'before-restore');
  c.run('PRAGMA defer_foreign_keys=ON');
  for (const t of tables(c)) {
    const cols = c.all(`SELECT name FROM pragma_table_info('${t}')`).map(r => r.name);
    c.run(`DELETE FROM ${t}`);
    for (const row of Array.isArray(b.tables[t]) ? b.tables[t] : []) {
      const k = cols.filter(x => row[x] !== undefined);
      c.run(`INSERT INTO ${t}(${k.map(x => `"${x}"`)}) VALUES(${k.map(() => '?')})`, ...k.map(x => row[x]));
    }
  }
  for (const t of tables(c)) {
    for (const f of c.all(`SELECT "table" AS parent, "from" AS col, "to" AS key FROM pragma_foreign_key_list('${t}')`)) {
      if (c.val(`SELECT 1 FROM ${t} x WHERE x."${f.col}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${f.parent} p WHERE p."${f.key || 'id'}"=x."${f.col}") LIMIT 1`)) bad('That backup is damaged: some records point to things that aren’t in it. Nothing was changed.');
    }
  }
  c.run("INSERT OR REPLACE INTO meta VALUES('schema',?)", String(db.SCHEMA_VERSION));
  for (const t of ['sessions', 'idem', 'throttle']) c.run(`DELETE FROM ${t}`);
}
