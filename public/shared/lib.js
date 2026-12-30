// The small core both apps share: rendering, data, routing, formatting.
import { h, render, Fragment, createContext } from './vendor/preact.js';
import { useState, useEffect, useRef, useMemo, useCallback, useContext, useErrorBoundary } from './vendor/hooks.js';
import htm from './vendor/htm.js';
import ICONS from './icons.js';

export const html = htm.bind(h);
export { h, render, Fragment, createContext, useState, useEffect, useRef, useMemo, useCallback, useContext, useErrorBoundary };

export const Icon = ({ n, s = 18, label }) => {
  const parts = ICONS[n] || ICONS.info;
  return h('svg', { class: 'ico', width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': label ? null : 'true', 'aria-label': label, role: label ? 'img' : null }, parts.map(([t, a]) => h(t, a)));
};

// ---------------------------------------------------------------- app state
export const app = { state: null, surface: 'desk', online: navigator.onLine, listeners: new Set() };
export const emit = (type, detail) => app.listeners.forEach(f => f(type, detail));
export const on = f => { app.listeners.add(f); return () => app.listeners.delete(f); };
export const can = p => app.state?.me?.can?.includes(p);
export const me = () => app.state?.me || {};
export const cur = () => app.state?.settings?.currency || '₹';

// --------------------------------------------------------------------- calls
export class CallError extends Error {
  constructor(status, body) { super(body?.error || 'Fab OS didn’t answer.'); this.status = status; Object.assign(this, body || {}); this.message = body?.error || this.message; }
}
const newKey = () => crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

export async function call(method, url, body, opts = {}) {
  const head = { 'X-FabOS': '1', 'X-Surface': app.surface, 'X-Requested-With': 'XMLHttpRequest' };   // the last one makes an expired email sign-in answer 401 instead of redirecting
  if (method === 'POST') head['Idempotency-Key'] = opts.key || newKey();      // a double tap or a retry counts once
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined && method !== 'GET') { head['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), opts.timeout || 30000);
  let res;
  try { res = await fetch(url, { method, headers: head, body: payload, credentials: 'same-origin', signal: stop.signal }); }
  catch { setOnline(false); throw new CallError(0, { error: 'Can’t reach Fab OS. Check your internet connection.' }); }
  finally { clearTimeout(timer); }
  setOnline(!res.headers.get('x-fabos-cached'));
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/login') { cache.clear(); emit('signed-out'); if (url === '/api/state') return { stage: 'enter' }; }
    if (data?.must_change) emit('must-change');
    throw new CallError(res.status, data);
  }
  if (method !== 'GET' && !opts.quiet) changed();
  return data;
}
export const get = (u, o) => call('GET', u, undefined, o);
export const post = (u, b, o) => call('POST', u, b || {}, o);
export const patch = (u, b, o) => call('PATCH', u, b || {}, o);
export const del = u => call('DELETE', u);

function setOnline(v) { if (app.online !== v) { app.online = v; emit('online', v); } }
addEventListener('offline', () => setOnline(false));
addEventListener('online', () => { pulse(); });

// ---------------------------------------------------- live data with a cache
const cache = new Map();
export const clearCache = () => cache.clear();
export const changed = () => emit('changed');
export function useApi(url, deps = []) {
  const [, bump] = useState(0);
  const live = useRef(url);
  live.current = url;
  const load = useCallback(async () => {
    if (!url) return;
    try { const d = await get(url); cache.set(url, { data: d }); }
    catch (e) { const old = cache.get(url); cache.set(url, { data: e.status === 404 ? undefined : old?.data, error: e }); }
    if (live.current === url) bump(n => n + 1);
  }, [url]);
  useEffect(() => { load(); return on(t => t === 'changed' && load()); }, [url, ...deps]);
  const hit = url ? cache.get(url) : null;
  return { data: hit?.data, error: hit?.error, loading: url && !hit, reload: load };
}

export async function refreshState() {
  const s = await get('/api/state');
  app.state = s; emit('state'); return s;
}
let lastRev = null;
export async function pulse() {
  if (document.hidden || app.state?.stage !== 'ready') return;
  try {
    const p = await get('/api/pulse');
    if (app.state && p.unread !== app.state.unread) { app.state.unread = p.unread; emit('state'); badge(p.unread); }
    if (lastRev !== null && p.rev !== lastRev) changed();
    lastRev = p.rev;
  } catch { /* shown by the offline banner */ }
}
setInterval(pulse, 12000);
document.addEventListener('visibilitychange', pulse);
const badge = n => { try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch { /* not installed */ } };

// -------------------------------------------------------------------- routes
export const path = () => { const p = decodeURI(location.hash.slice(1)) || '/'; return p.startsWith('/') ? p : '/'; };
export const go = (to, replace) => { const u = '#' + encodeURI(to); replace ? history.replaceState(null, '', u) || dispatchEvent(new HashChangeEvent('hashchange')) : location.hash = u; };
export function useRoute() {
  const [p, set] = useState(path());
  useEffect(() => { const f = () => { set(path()); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const [pathname, query = ''] = p.split('?');
  return { path: pathname, parts: pathname.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(query)), full: p };
}
export const setQuery = q => { const [p] = path().split('?'); const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString(); go(p + (s ? '?' + s : ''), true); };

// ------------------------------------------------------------------- wording
export const n = v => v === null || v === undefined ? '?' : (+(+v).toFixed(2)).toLocaleString('en-IN');
export const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : many || one + 's'}`;
export const money = v => cur() + (+v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const D = s => new Date(s.length === 10 ? s + 'T00:00' : s);
export const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => iso(new Date());
export const addDays = (s, k) => { const d = D(s); d.setDate(d.getDate() + k); return iso(d); };
export const dayName = s => D(s).toLocaleDateString('en-GB', { weekday: 'long' });
export const date = s => { if (!s) return ''; const d = D(s), y = Math.abs(d - Date.now()) > 26e9; return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(y ? { year: 'numeric' } : {}) }).replace(',', ''); };
export const time = s => D(s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
export const when = s => s ? `${date(s)}, ${time(s)}` : '';
export const daysTo = s => Math.round((D(s.slice(0, 10)) - D(today())) / 864e5);
export const due = s => { if (!s) return ''; const k = daysTo(s); return k === 0 ? 'today' : k === 1 ? 'tomorrow' : k === -1 ? 'yesterday' : k < 0 ? `${-k} days ago` : k < 7 ? D(s).toLocaleDateString('en-GB', { weekday: 'long' }) : date(s); };
export const ago = s => { const m = (Date.now() - D(s)) / 6e4; return m < 1 ? 'just now' : m < 60 ? `${Math.floor(m)} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : m < 2880 ? 'yesterday' : m < 10080 ? `${Math.floor(m / 1440)} days ago` : date(s); };
export const size = b => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
export const first = s => (s || '').split(' ')[0];
export const cls = (...a) => a.filter(Boolean).join(' ');
export const ROLE = { lead: 'Lead', admin: 'Admin', trainer: 'Trainer', intern: 'Student mentor' };
export const KIND = { component: 'Component', consumable: 'Consumable', tool: 'Tool', kitpart: 'Kit part' };
export const SEV = { minor: 'Minor', normal: 'Needs a look', 'stops-work': 'Stops work', safety: 'Safety' };
export const MSTATE = { ok: 'Working', limited: 'Limited', down: 'Down', retired: 'Retired' };
export const REASON = { opening: 'Opening stock', import: 'Imported', use: 'Used', borrow: 'Borrowed', return: 'Returned', putback: 'Put back', restock: 'New stock', found: 'Found', move: 'Moved', count: 'Counted', undo: 'Undone', kit: 'Used in a kit', damaged: 'Damaged', lost: 'Lost' };

// -------------------------------------------------------------------- toasts
let toastId = 0;
export const toast = (text, opts = {}) => emit('toast', { id: ++toastId, text, ...opts });
export const oops = e => toast(e.message || String(e), { bad: true });

// ------------------------------------------------- offline queue (mobile app)
// Only simple, additive actions are queued. Each keeps its own key, so a retry can never count twice.
const QKEY = 'fabos-queue';
const readQ = () => { try { return JSON.parse(localStorage.getItem(QKEY)) || []; } catch { return []; } };
const writeQ = q => { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { /* storage full or blocked */ } emit('queue', q.length); };
export const queued = () => readQ().filter(j => j.user === me().id);
export const dropQueued = key => writeQ(readQ().filter(j => j.key !== key));
const QUEUEABLE = /^\/api\/(stock\/take|stock\/add|tickets|loans\/\d+\/return|tasks|stocktakes\/\d+\/count|checklists\/\d+\/tick|notes\/)/;
export async function send(method, url, body, label) {
  const key = newKey();
  try { return await call(method, url, body, { key, timeout: 9000 }); }
  catch (e) {
    if (e.status !== 0 || method !== 'POST' || app.surface !== 'pocket' || !QUEUEABLE.test(url)) throw e;
    writeQ([...readQ(), { key, method, url, body, label, user: me().id, at: new Date().toISOString() }]);
    toast('Saved on this phone. It will send when you’re back online.');
    return { queued: true };
  }
}
let flushing = false;
export async function flush() {
  if (flushing || app.state?.stage !== 'ready') return;
  flushing = true;
  try {
    for (const job of queued()) {
      if (job.failed) continue;
      try { await call(job.method, job.url, job.body, { key: job.key, quiet: true, timeout: 9000 }); dropQueued(job.key); toast(`Sent: ${job.label}`); changed(); }
      catch (e) { if (e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500) break; writeQ(readQ().map(j => j.key === job.key ? { ...j, failed: e.message } : j)); toast(`Couldn’t send “${job.label}”: ${e.message}`, { bad: true }); }
    }
  } finally { flushing = false; }
}
on((t, v) => { if (t === 'online' && v) flush(); });
