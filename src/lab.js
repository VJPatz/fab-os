// The lab: one Durable Object that owns the database. Requests run one at a time, each in one transaction,
// so two people taking the last servo can't both succeed.
import { DurableObject } from 'cloudflare:workers';
import * as db from './db.js';
import { ApiError, Ctx, ROUTES } from './core.js';
import { setZone, token } from './util.js';
import { DESK_IDLE, POCKET_IDLE, MAX_AGE, token_hash, by_email, download } from './team.js';
import { version } from '../package.json';
import { autoBackup } from './backup.js';
import { build } from './demo.js';
import './stock.js';
import './machines.js';
import './work.js';
import './programs.js';
import './fix.js';
import './library.js';
import './smart.js';
import './ask.js';
import './importer.js';

const js = (data, status = 200) => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const DOWNLOAD = /^\/api\/(file\/|export\/|backup\/|qr$)/;
// A public demo must not be somewhere strangers can store files or lock each other out.
const DEMO_OFF = [/^\/api\/files\//, /^\/api\/users/, /^\/api\/me\/password$/, /^\/api\/settings$/, /^\/api\/backups?/, /^\/api\/restore$/, /^\/api\/import/];

export class Lab extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.demo = env.DEMO === '1';
    this.setup_code = env.SETUP_CODE || '';
    this.source = /^https:\/\//.test(env.SOURCE_URL || '') ? env.SOURCE_URL : '';
    this.db = new db.DB(ctx.storage.sql);
    this.cache = new Map();
    setZone(env.TIMEZONE || 'Asia/Kolkata');
    ctx.blockConcurrencyWhile(async () => ctx.storage.transactionSync(() => {
      db.init(this.db);
      // tests and local trials: the made-up lab, with every feature switched on
      if (env.SEED === '1' && this.db.val('SELECT 1 FROM users') === null) build(new Ctx(this.db, this));
    }));
  }

  /** The demo lab starts over every day, so nothing a visitor types stays. */
  freshDemo() {
    const made = this.db.val("SELECT value FROM meta WHERE key='demo_day'"), want = `${db.today()} ${version}`;   // a new version also starts it over
    if (made === want) return;
    this.ctx.storage.transactionSync(() => {
      this.db.all('PRAGMA defer_foreign_keys=ON');
      const tables = this.db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'");
      for (const t of tables) this.db.all(`DELETE FROM ${t.name}`);
      this.db.all('INSERT INTO meta VALUES(?,?)', 'schema', String(db.SCHEMA_VERSION));
      db.init(this.db);
      build(new Ctx(this.db, this));
      this.db.all('INSERT INTO meta VALUES(?,?)', 'demo_day', want);
    });
    this.cache.clear();
  }

  async fetch(request) {
    const url = new URL(request.url), path = url.pathname, method = request.method, write = method !== 'GET';
    try {
      if (this.demo) {
        this.freshDemo();
        if (write && DEMO_OFF.some(rx => rx.test(path))) throw new ApiError(403, 'This is switched off in the public demo.');
      }
      const c = new Ctx(this.db, this), before = [this.db.reads, this.db.writes];
      c.ip = request.headers.get('x-ip') || '';
      c.ua = request.headers.get('user-agent') || '';
      c.surface = request.headers.get('x-surface') === 'pocket' ? 'pocket' : 'desk';
      c.token = (/(?:^|;\s*)__Host-fabos=([\w-]{20,100})/.exec(request.headers.get('cookie') || '') || [])[1] || '';
      c.email = request.headers.get('x-visitor') || '';
      for (const [k, v] of [...url.searchParams].slice(0, 30)) c.query[k.slice(0, 40)] = v.slice(0, 500);
      if (write) await this.read(request, c, path);
      this.who(c);
      if (!write && DOWNLOAD.test(path)) return this.download(c, path);
      const key = !write && c.user ? `${c.user.id} ${path}${url.search}` : '', hit = key && this.cache.get(key);
      if (hit && Date.now() - hit.at < 2e4) return js(hit.body);
      const out = this.run(c, method, path, (request.headers.get('idempotency-key') || '').slice(0, 80));
      const body = typeof out === 'string' ? out : JSON.stringify(out);
      if (write) this.cache.clear();
      else if (key) { if (this.cache.size > 300) this.cache.clear(); this.cache.set(key, { at: Date.now(), body }); }
      const res = js(body);
      if (this.env.COUNT === '1') { res.headers.set('x-reads', String(this.db.reads - before[0])); res.headers.set('x-writes', String(this.db.writes - before[1])); }
      if (c.cookie !== null) res.headers.append('Set-Cookie', `__Host-fabos=${c.cookie}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${c.cookie ? MAX_AGE : 0}`);
      if (write && c.user && !this.demo) autoBackup(this, c);
      return res;
    } catch (e) {
      if (write) this.cache.clear();
      if (e instanceof ApiError) return js({ error: e.message, ...e.extra }, e.status);
      const ref = token(3), odd = e instanceof TypeError || e instanceof RangeError;
      console.error(`${ref} ${method} ${path}`, e?.stack || e);
      if (/exceeded.*(limit|quota)|daily/i.test(e?.message || '')) return js({ error: 'Today’s free Cloudflare limit is used up. It resets at midnight UTC (5:30 am in India).' }, 503);
      return js({ error: odd ? `Something in that request wasn't valid. (ref ${ref})` : `Something went wrong on the server. Look for ${ref} in the logs.` }, odd ? 400 : 500);
    }
  }

  async read(request, c, path) {
    const type = request.headers.get('content-type') || '';
    if (type.startsWith('multipart/')) {
      let form;
      try { form = await request.formData(); } catch { throw new ApiError(400, "That request couldn't be read."); }
      for (const v of form.values()) if (typeof v !== 'string') c.files.push([v.name || 'file', new Uint8Array(await v.arrayBuffer())]);
      if (c.files.length > 8) throw new ApiError(400, 'Add up to 8 files at a time.');
      return;
    }
    const raw = await request.arrayBuffer();
    if (raw.byteLength > (path === '/api/import/commit' ? 8 : 4) * 2 ** 20) throw new ApiError(413, "That's too large.");
    if (!raw.byteLength) return;
    let body;
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { throw new ApiError(400, "That request couldn't be read."); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Unexpected request.');
    c.body = body;
  }

  /** Who is asking: the email Access vouched for, or a session cookie. Never both. */
  who(c) {
    if (c.email) { c.user = by_email(c, c.email); return; }
    if (!c.token) return;
    const t = Date.now() / 1000, s = c.one('SELECT * FROM sessions WHERE token=?', token_hash(c.token));
    if (!s || s.expires <= t || t - s.seen >= (s.surface === 'pocket' ? POCKET_IDLE : DESK_IDLE)) return;
    c.user = c.one('SELECT * FROM users WHERE id=? AND active=1', s.user_id);
    if (c.user && t - s.seen > 600) c.run('UPDATE sessions SET seen=? WHERE token=?', t, s.token);
  }

  download(c, path) {
    if (!c.user) throw new ApiError(401, 'Please sign in.');
    if (c.user.must_change) throw new ApiError(403, 'Choose your own password first.', { must_change: true });
    const { data, type, name, inline = false, keep = false } = this.ctx.storage.transactionSync(() => download(c, path));
    return new Response(data, { headers: { 'Content-Type': type, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': keep ? 'private, max-age=86400' : 'no-store' } });
  }

  run(c, method, path, idem) {
    let known = false;
    for (const r of ROUTES) {
      const m = r.rx.exec(path);
      if (!m) continue;
      known = true;
      if (r.method !== method) continue;
      if (!r.open) {
        if (!c.user) throw new ApiError(401, c.email ? 'Your email isn’t on this lab’s team yet. Ask an admin to add it.' : 'Please sign in.');
        if (c.user.must_change && path !== '/api/me/password') throw new ApiError(403, 'Choose your own password first.', { must_change: true });
        if (r.perm) c.need(r.perm);
      }
      const args = Object.entries(m.groups || {}).map(([k, v]) => (k === 'id' ? Number(v) : v));
      if (args.some(a => typeof a === 'number' && !Number.isSafeInteger(a))) throw new ApiError(404, 'Not found.');
      if (method === 'GET') return r.fn(c, ...args);
      let after = null;
      const out = this.ctx.storage.transactionSync(() => {
        const key = idem && c.user ? idem : '';
        if (key) {
          const old = c.one('SELECT body FROM idem WHERE key=? AND user_id=?', key, c.user.id);
          if (old) return old.body;
        }
        let res;
        try { res = r.fn(c, ...args); }
        catch (e) {
          // a failed sign-in still has to be counted, so it is saved and then reported
          if (e instanceof ApiError && e.extra.commit) { delete e.extra.commit; after = e; return null; }
          throw e;
        }
        if (key && c.user) {
          const t = Date.now() / 1000;
          c.run('INSERT INTO idem VALUES(?,?,?,?)', key, c.user.id, JSON.stringify(res), t);
          if (Math.random() < 0.02) c.run('DELETE FROM idem WHERE ts<?', t - 3 * 86400);
        }
        return res;
      });
      if (after) throw after;
      return out;
    }
    throw new ApiError(known ? 405 : 404, 'Not found.');
  }
}
