// Request context, routing table, validation, permissions and passwords.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import * as db from './db.js';
import { Day, Stamp, round } from './util.js';

export const ROUTES = [];
export class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const bad = (message, extra) => { throw new ApiError(400, message, extra); };

/** Register a handler. `perm` is checked before the handler runs. */
export function api(method, path, perm, fn, open = false) {
  const rx = new RegExp('^' + path.replace(/\{(\w+)\}/g, (_, k) => `(?<${k}>${k === 'id' ? '[0-9]{1,18}' : '[A-Za-z0-9_-]{1,40}'})`) + '$');
  ROUTES.push({ method, rx, perm, fn, open });
}

const ALL = ['lead', 'admin', 'trainer', 'intern'], STAFF = ['lead', 'admin', 'trainer'], ADMINS = ['lead', 'admin'];
export const PERMS = {
  view: ALL, 'stock.use': ALL, 'stock.receive': STAFF, 'stock.adjust': ADMINS, 'item.edit': ADMINS, count: ALL, stocktake: ADMINS, 'kit.edit': STAFF, 'kit.use': ALL,
  'machine.edit': ADMINS, 'machine.status': STAFF, service: STAFF, 'ticket.new': ALL, 'ticket.fix': STAFF, book: ALL, induct: STAFF,
  'project.new': STAFF, 'req.new': STAFF, 'req.submit': ADMINS, 'req.decide': ADMINS, 'req.order': ADMINS,
  'program.edit': ADMINS, 'program.run': STAFF, 'venture.view': STAFF, 'venture.edit': STAFF, 'venture.decide': ADMINS,
  'library.lesson': ALL, 'library.edit': STAFF, checks: ALL, 'checklist.edit': ADMINS,
  users: ADMINS, settings: ADMINS, backup: ADMINS, restore: ['lead'], audit: ADMINS, import: ADMINS, export: STAFF, report: STAFF,
};
export const can = (user, perm) => PERMS[perm].includes(user.role);

const NAME = /^[a-z_]+$/;
const col = k => { if (!NAME.test(k)) throw new Error('bad column ' + k); return `"${k}"`; };

export class Ctx {
  constructor(store, lab) {
    this.db = store;
    this.lab = lab;
    this.user = null;
    this.body = {};
    this.query = {};
    this.files = [];
    this.ip = this.ua = this.token = '';
    this.surface = 'desk';
    this.cookie = null;
  }
  // -------------------------------------------------------------- database
  one(q, ...a) { return this.db.one(q, ...a); }
  all(q, ...a) { return this.db.all(q, ...a); }
  val(q, ...a) { return this.db.val(q, ...a); }
  run(q, ...a) { this.db.all(q, ...a); }
  insert(table, row) {
    const k = Object.keys(row);
    return this.val(`INSERT INTO ${table}(${k.map(col)}) VALUES(${k.map(() => '?')}) RETURNING rowid`, ...Object.values(row));
  }
  update(table, id, row) {
    const k = Object.keys(row);
    if (k.length) this.run(`UPDATE ${table} SET ${k.map(x => col(x) + '=?')} WHERE id=?`, ...Object.values(row), id);
  }
  get(table, id, label) {
    const r = this.one(`SELECT * FROM ${table} WHERE id=?`, id);
    if (!r) throw new ApiError(404, `That ${label} no longer exists.`);
    return r;
  }
  log(action, entity, id, summary) { db.audit(this.db, this.user, action, entity, id, summary, this.ip); }
  need(perm) { if (!can(this.user, perm)) throw new ApiError(403, "Your role can't do this. Ask an admin or the lead."); }
  notify(ids, text, link = '') {
    for (const user_id of new Set(ids)) if (user_id && user_id !== this.user.id) this.insert('notices', { user_id, ts: db.now(), text, link });
  }
  // ------------------------------------------------------------ validation
  text(key, label, { required = false, max = 200, default: dflt = '' } = {}) {
    let v = this.body[key] ?? dflt;
    if (typeof v !== 'string' && typeof v !== 'number') bad(`${label || key} should be text.`, { field: key });
    v = String(v).replaceAll('\0', '').trim();
    if (required && !v) bad(`${label || key[0].toUpperCase() + key.slice(1)} is needed.`, { field: key });
    if ([...v].length > max) bad(`${label || key} is too long (limit ${max} characters).`, { field: key });
    return v;
  }
  num(key, label, { required = false, min = null, max = 1e9, default: dflt = null, whole = false } = {}) {
    let v = this.body[key];
    if (v === undefined || v === null || v === '') {
      if (required) bad(`${label || key[0].toUpperCase() + key.slice(1)} is needed.`, { field: key });
      return dflt;
    }
    v = typeof v === 'number' ? v : typeof v === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(v) ? Number(v) : NaN;
    if (!Number.isFinite(v)) bad(`${label || key} should be a number.`, { field: key });
    if (min !== null && v < min) bad(`${label || key} must be at least ${fmt(min)}.`, { field: key });
    if (v > max) bad(`${label || key} is too large.`, { field: key });
    if (whole && !Number.isInteger(v)) bad(`${label || key} should be a whole number.`, { field: key });
    return round(v, 3);
  }
  qty(key = 'qty', label = 'Quantity') {
    const v = this.num(key, label, { required: true, min: 0 });
    if (v <= 0) bad(`${label} must be more than zero.`, { field: key });
    return v;
  }
  flag(key, dflt = 0) { return [1, true, '1', 'true', 'on'].includes(this.body[key] ?? dflt) ? 1 : 0; }
  pick(key, options, dflt = null, label = null) {
    const v = this.body[key] === undefined ? dflt : this.body[key];
    if (!options.includes(v)) bad(`Choose a valid ${label || key}.`, { field: key });
    return v;
  }
  ref(key, table, label, required = false) {
    let v = this.body[key];
    if (v === undefined || v === null || v === '' || v === 0 || v === '0') {
      if (required) bad(`Choose a ${label}.`, { field: key });
      return null;
    }
    v = typeof v === 'number' || (typeof v === 'string' && /^\d{1,15}$/.test(v)) ? Math.trunc(Number(v)) : NaN;
    if (!Number.isSafeInteger(v)) bad(`Choose a valid ${label}.`, { field: key });
    if (this.val(`SELECT 1 FROM ${table} WHERE id=?`, v) === null) bad(`That ${label} no longer exists.`, { field: key });
    return v;
  }
  date(key, label, required = false) {
    const v = this.body[key];
    if (!v) {
      if (required) bad(`${label || key[0].toUpperCase() + key.slice(1)} is needed.`, { field: key });
      return null;
    }
    try { return Day.parse(String(v).slice(0, 10)).iso(); }
    catch { bad(`${label || key} isn't a valid date.`, { field: key }); }
  }
  when(key, label, required = true) {
    const v = this.body[key];
    if (!v) {
      if (required) bad(`${label || key[0].toUpperCase() + key.slice(1)} is needed.`, { field: key });
      return null;
    }
    try { return Stamp.parse(String(v)).iso('minutes'); }
    catch { bad(`${label || key} isn't a valid date and time.`, { field: key }); }
  }
}

/** 12.0 -> 12, 0.5 -> 0.5 */
export const fmt = n => (n == null ? '?' : String(round(Number(n), 3)));

// ----------------------------------------------------------------- passwords
const N = 2 ** 14, COST = { r: 8, p: 1, maxmem: 2 ** 26 };
const COMMON = new Set(['password', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', 'password1', 'password123', 'admin123', 'makerspace', 'makerspace123', 'welcome123', 'iloveyou', '11111111', '00000000', 'abcd1234', 'fabos123', 'letmein1']);
export function hash_pw(pw) {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString('base64')}$${scryptSync(pw, salt, 32, { N, ...COST }).toString('base64')}`;
}
export function check_pw(pw, stored) {
  const [kind, n, salt, want] = (stored || '').split('$');
  if (kind !== 'scrypt' || !want) return false;
  const a = Buffer.from(want, 'base64'), b = scryptSync(pw, Buffer.from(salt, 'base64'), 32, { N: +n, ...COST });
  return a.length === b.length && timingSafeEqual(a, b);
}
export function check_strength(pw, username = '') {
  if (pw.length < 10) bad('Use at least 10 characters. A short sentence works well.', { field: 'password' });
  if (pw.length > 200) bad('That password is too long.', { field: 'password' });
  const low = pw.toLowerCase();
  if (COMMON.has(low) || (username && low.includes(username.toLowerCase())) || new Set(low).size < 5) bad('That password is too easy to guess.', { field: 'password' });
}
