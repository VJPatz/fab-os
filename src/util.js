// Small helpers: lists, text, patterns and lab-local time.
export const yes = v => {
  if (v == null || v === false || v === '' || v === 0) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Set || v instanceof Map) return v.size > 0;
  if (Object.getPrototypeOf(v) === Object.prototype) return Object.keys(v).length > 0;
  return true;
};
export const isDict = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const len = v => (v instanceof Set ? v.size : isDict(v) ? Object.keys(v).length : v.length);
/** Anything loopable as an array. Plain objects give their keys. */
export const list = v => (Array.isArray(v) ? v : v == null ? [] : typeof v === 'object' && !v[Symbol.iterator] ? Object.keys(v) : [...v]);
export const has = (box, x) => (box instanceof Set ? box.has(x) : Array.isArray(box) || typeof box === 'string' ? box.includes(x) : Object.hasOwn(box, x));
export const firstFull = (...a) => a.find(yes) ?? a.at(-1);
export const str = v => (v == null ? '' : String(v));
export const int = v => {
  const n = typeof v === 'number' ? Math.trunc(v) : /^\s*[-+]?\d+\s*$/.test(v) ? parseInt(v, 10) : NaN;
  if (!Number.isFinite(n)) throw new TypeError('not a whole number');
  return n;
};
export const float = v => Number(v);
export const round = (v, places = 0) => {
  if (places) return Number(v.toFixed(places)) + 0;
  const f = Math.floor(v), d = v - f;
  return d === 0.5 ? (f % 2 ? f + 1 : f) : Math.round(v) + 0;
};
export const mod = (a, b) => ((a % b) + b) % b;
export const sum = a => a.reduce((t, x) => t + Number(x), 0);
export const maxOf = (a, d) => (a.length ? a.reduce((m, x) => (order(x, m) > 0 ? x : m)) : d);
export const minOf = (a, d) => (a.length ? a.reduce((m, x) => (order(x, m) < 0 ? x : m)) : d);
export const zip = (...a) => Array.from({ length: Math.min(...a.map(x => x.length)) }, (_, i) => a.map(x => x[i]));
export const range = (a, b, step = 1) => {
  if (b === undefined) [a, b] = [0, a];
  const out = [];
  for (let i = a; step > 0 ? i < b : i > b; i += step) out.push(i);
  return out;
};
const order = (a, b) => {
  if (Array.isArray(a)) {
    for (let i = 0; i < a.length; i++) {
      const o = order(a[i], b[i]);
      if (o) return o;
    }
    return 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
};
export const sorted = (a, key = x => x) => a.map(x => [key(x), x]).sort((p, q) => order(p[0], q[0])).map(p => p[1]);

// ---------------------------------------------------------------------- text
export const splitWords = s => s.split(/\s+/).filter(Boolean);
export const isDigits = s => /^\d+$/.test(s);
export const cap = s => s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase();
export const strip = (s, chars) => {
  let a = 0, z = s.length;
  while (a < z && chars.includes(s[a])) a++;
  while (z > a && chars.includes(s[z - 1])) z--;
  return s.slice(a, z);
};
export const token = bytes => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
export const below = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;

const cache = new Map();
const pattern = (rx, flags, wrap = s => s) => {
  const src = typeof rx === 'string' ? rx : rx.source, f = [...new Set((typeof rx === 'string' ? '' : rx.flags) + flags)].join(''), key = f + wrap('') + src;
  if (!cache.has(key)) cache.set(key, new RegExp(wrap(src), f));
  const r = cache.get(key);
  r.lastIndex = 0;
  return r;
};
/** Match object: numbered groups by index, named groups as properties, plus start() and end(). */
const found = m => {
  if (!m) return null;
  const at = m.index, size = m[0].length, out = Array.from(m, g => g ?? null);
  if (m.groups) for (const [k, v] of Object.entries(m.groups)) out[k] = v ?? null;
  out.start = () => at;
  out.end = () => at + size;
  return out;
};
export const search = (rx, s) => found(pattern(rx, '').exec(s));
export const matchStart = (rx, s) => found(pattern(rx, '', p => `^(?:${p})`).exec(s));
export const fullMatch = (rx, s) => found(pattern(rx, '', p => `^(?:${p})$`).exec(s));
export const sub = (rx, to, s) => s.replace(pattern(rx, 'g'), to);
export const findAll = (rx, s) => Array.from(s.matchAll(pattern(rx, 'g')), m => m[1] ?? m[0]);
export const findIter = (rx, s) => Array.from(s.matchAll(pattern(rx, 'g')), found);

// ---------------------------------------------------------------------- time
// The server runs in UTC. The lab doesn't. Times are kept as the lab's own wall clock.
export const DAY = 864e5;
export const span = { days: n => n * DAY, weeks: n => n * 7 * DAY, hours: n => n * 36e5, minutes: n => n * 6e4 };
let zone = 'Asia/Kolkata';
export const setZone = z => { new Intl.DateTimeFormat('en', { timeZone: z }); zone = z; };
const p2 = n => String(n).padStart(2, '0');
const wall = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date()).map(x => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
};
const NAMES = { a: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], b: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] };
export class Stamp {
  constructor(ms) { this.ms = ms; this.d = new Date(ms); }
  static now() { return new Stamp(wall()); }
  static parse(s) {
    const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?(?:Z|[+-]\d\d:\d\d)?$/.exec(s);
    if (!m) throw new RangeError('not a date and time');
    const day = Day.of(+m[1], +m[2], +m[3]), [h, mi, sec] = [+(m[4] || 0), +(m[5] || 0), +(m[6] || 0)];
    if (h > 23 || mi > 59 || sec > 59) throw new RangeError('not a time');
    return new Stamp(day.ms + ((h * 60 + mi) * 60 + sec) * 1000);
  }
  valueOf() { return this.ms; }
  plus(ms) { const r = new this.constructor(this.ms + ms); if (!(r.year > 0 && r.year < 10000)) throw new RangeError('date out of range'); return r; }
  with({ hour, minute, second }) { const d = new Date(this.ms); d.setUTCHours(hour ?? d.getUTCHours(), minute ?? d.getUTCMinutes(), second ?? d.getUTCSeconds(), 0); return new Stamp(+d); }
  date() { return new Day(Math.floor(this.ms / DAY) * DAY); }
  get year() { return this.d.getUTCFullYear(); }
  get month() { return this.d.getUTCMonth() + 1; }
  get day() { return this.d.getUTCDate(); }
  get hour() { return this.d.getUTCHours(); }
  get minute() { return this.d.getUTCMinutes(); }
  /** Monday is 0. */
  weekday() { return (this.d.getUTCDay() + 6) % 7; }
  get text() { return `${String(this.year).padStart(4, '0')}-${p2(this.month)}-${p2(this.day)}`; }
  iso(to) { return `${this.text}T${p2(this.hour)}:${p2(this.minute)}${to === 'minutes' ? '' : ':' + p2(this.d.getUTCSeconds())}`; }
  /** "Tue 29 Dec" */
  get short() { return `${NAMES.a[this.d.getUTCDay()]} ${p2(this.day)} ${NAMES.b[this.month - 1]}`; }
  /** "3:05 pm" */
  get clock() { return `${this.hour % 12 || 12}:${p2(this.minute)} ${this.hour < 12 ? 'am' : 'pm'}`; }
}
export class Day extends Stamp {
  static today() { return Stamp.now().date(); }
  static of(y, m, d) {
    const t = new Date(Date.UTC(2000, m - 1, d));
    t.setUTCFullYear(y, m - 1, d);
    if (!(y > 0 && y < 10000) || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) throw new RangeError('no such date');
    return new Day(+t);
  }
  static parse(s) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
    if (!m) throw new RangeError('not a date');
    return Day.of(+m[1], +m[2], +m[3]);
  }
  iso() { return this.text; }
}
