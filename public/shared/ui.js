// Building blocks: buttons, dialogs, pickers, forms, notes, files.
import { html, h, Icon, useState, useEffect, useRef, useMemo, useApi, app, on, emit, call, get, post, patch, del, send, toast, oops, cls, n, date, ago, when, size, can, me, first, today, KIND, go, changed } from './lib.js';

export const Btn = ({ icon, children, kind = '', busy, ...p }) => html`<button type="button" class=${cls('btn', kind, !children && 'only')} disabled=${busy || p.disabled} ...${p}>${icon && html`<${Icon} n=${icon} />`}${children && html`<span>${children}</span>`}</button>`;
export const A = ({ to, children, ...p }) => html`<a href=${'#' + encodeURI(to)} ...${p}>${children}</a>`;
export const Tag = ({ tone = '', children, title }) => html`<span class=${cls('tag', tone)} title=${title}>${children}</span>`;
export const Empty = ({ icon = 'boxes', title, children, action }) => html`<div class="empty"><${Icon} n=${icon} s=${26} /><h3>${title}</h3>${children && html`<p>${children}</p>`}${action}</div>`;
export const Avatar = ({ name = '?', color = 0, s = 28 }) => html`<span class=${`avatar c${color % 8}`} style=${{ width: s + 'px', height: s + 'px', fontSize: s * .4 + 'px' }} aria-hidden="true">${name.split(' ').filter(w => /^\p{L}/u.test(w)).map(w => w[0]).slice(0, 2).join('')}</span>`;
export const Meter = ({ value, max = 100, tone = '', label }) => html`<span class=${cls('meter', tone)} role="img" aria-label=${label || `${Math.round(value / max * 100)}%`}><i style=${{ width: Math.min(100, Math.max(0, value / (max || 1) * 100)) + '%' }}></i></span>`;
export const Loading = () => html`<div class="loading" role="status"><i></i><i></i><i></i><span class="sr">Loading</span></div>`;
export const Load = ({ r, children }) => r.data !== undefined && r.data !== null ? children(r.data) : r.error ? html`<${Empty} icon="triangle-alert" title=${r.error.status === 404 ? 'Not here any more' : 'Couldn’t load this'} action=${html`<${Btn} onClick=${r.reload} icon="refresh-cw">Try again</${Btn}>`}>${r.error.message}</${Empty}>` : html`<${Loading} />`;

export const Health = ({ h: x }) => !x || x.score === null ? html`<${Tag}>${{ idea: 'Idea', hold: 'On hold', done: 'Done', archived: 'Archived', planned: 'Planned', paused: 'Paused', closed: 'Finished' }[x?.state] || ''}</${Tag}>` : html`<${Tag} tone=${{ good: 'good', watch: 'warn', risk: 'bad' }[x.state]} title=${x.why.map(w => w.text || w).join('\n')}>${{ good: 'On track', watch: 'Watch', risk: 'At risk' }[x.state]}</${Tag}>`;
export const StockTag = ({ i }) => i.state === 'uncounted' ? html`<${Tag}>Not counted</${Tag}>` : i.state === 'out' ? html`<${Tag} tone="bad">Out</${Tag}>` : i.state === 'low' ? html`<${Tag} tone="warn">Low</${Tag}>` : i.state === 'retired' ? html`<${Tag}>Retired</${Tag}>` : null;
export const qtyText = i => i.qty === null || i.qty === undefined ? '–' : n(i.qty) + (i.uncounted ? '+' : '');

// ------------------------------------------------------------------- dialogs
let push;
export const openDialog = (render, opts = {}) => new Promise(done => push({ render, opts, done }));
export function Dialogs() {
  const [stack, set] = useState([]);
  push = d => set(s => [...s, { ...d, id: Math.random() }]);
  useEffect(() => { const f = () => set(s => { s.forEach(d => d.done(null)); return []; }); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const close = (d, v) => { set(s => s.filter(x => x.id !== d.id)); d.done(v); };
  return stack.map(d => html`<${Dialog} key=${d.id} opts=${d.opts} close=${v => close(d, v ?? null)}>${c => d.render(c)}</${Dialog}>`);
}
function Dialog({ opts, close, children }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); const f = ref.current.querySelector('[data-focus]'); if (f && (app.surface === 'desk' || opts.focus)) f.focus(); return () => ref.current?.close?.(); }, []);
  const down = useRef(false);
  return html`<dialog ref=${ref} class=${cls('dialog', opts.wide && 'wide')} aria-label=${opts.title} onCancel=${e => { e.preventDefault(); close(); }}
    onMouseDown=${e => { down.current = e.target === ref.current; }} onClick=${e => { if (e.target === ref.current && down.current && !opts.sticky) close(); }}>
    <div class="dialog-in">${opts.title && html`<header><h2>${opts.title}</h2><button class="x" type="button" onClick=${() => close()} aria-label="Close"><${Icon} n="x" /></button></header>`}${children(close)}</div></dialog>`;
}
export const confirmBox = (title, text, label = 'Yes', danger) => openDialog(close => html`<div class="body"><p>${text}</p></div><footer><${Btn} onClick=${() => close()}>Cancel</${Btn}><${Btn} kind=${danger ? 'danger' : 'main'} data-focus onClick=${() => close(true)}>${label}</${Btn}></footer>`, { title });

/** Delete a record made by mistake. If something depends on it, the server says what to do instead. */
export async function erase(url, title, text, then) {
  if (!await confirmBox(title, text + ' This can’t be undone.', 'Delete', true)) return;
  try { const r = await del(url); toast('Deleted'); then?.(r); } catch (e) { oops(e); }
}
export const closeDialog = () => document.querySelector('dialog[open]')?.dispatchEvent(new Event('cancel', { cancelable: true }));

export function Toasts() {
  const [list, set] = useState([]);
  useEffect(() => on((t, d) => { if (t !== 'toast') return; set(l => [...l.slice(-2), d]); setTimeout(() => set(l => l.filter(x => x.id !== d.id)), d.undo ? 9000 : d.bad ? 7000 : 4200); }), []);
  const drop = id => set(l => l.filter(x => x.id !== id));
  // A popover sits above open dialogs, so messages are never hidden behind one.
  const ref = useRef();
  useEffect(() => { const e = ref.current; if (!e?.showPopover) return; try { if (e.matches(':popover-open')) e.hidePopover(); if (list.length) e.showPopover(); } catch { /* old browser */ } }, [list]);
  return html`<div class="toasts" popover="manual" ref=${ref} aria-live="polite">${list.map(d => html`<div key=${d.id} class=${cls('toast', d.bad && 'bad')}><${Icon} n=${d.bad ? 'triangle-alert' : 'check'} /><span>${d.text}</span>
    ${d.undo && html`<button type="button" onClick=${async () => { drop(d.id); try { await post('/api/moves/undo', { batch: d.undo }); toast('Undone'); } catch (e) { oops(e); } }}>Undo</button>`}<button type="button" class="x" aria-label="Dismiss" onClick=${() => drop(d.id)}><${Icon} n="x" s=${15} /></button></div>`)}</div>`;
}

// ------------------------------------------------------------------- pickers
const SOURCES = {
  item: { url: '/api/items', sub: i => `${qtyText(i)} ${i.unit} · ${i.places || 'no place'}`, extra: i => `${i.aliases} ${i.code}`, none: 'Choose an item' },
  project: { url: '/api/projects', sub: p => p.code, none: 'No project' }, machine: { url: '/api/machines', sub: m => m.location || m.type, extra: m => m.aliases, none: 'Choose a machine' },
  location: { url: '/api/locations', sub: l => l.zone, none: 'Choose a place' }, kit: { url: '/api/kits', sub: k => k.audience, none: 'No kit' }, program: { url: '/api/programs', sub: p => p.kind, none: 'No program' },
  user: { list: () => app.state.users.filter(u => u.active), sub: u => u.username, none: 'Nobody' }, venture: { url: '/api/ventures', pick: d => d.list, sub: v => v.stage, none: 'No idea linked' },
};
const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const filterList = (list, q, text) => {
  const ws = norm(q).split(' ').filter(Boolean);
  if (!ws.length) return list;
  const hit = [];
  for (const x of list) { const t = norm(text(x)); if (ws.every(w => t.includes(w))) hit.push([t.startsWith(ws[0]) ? 0 : t.includes(' ' + ws[0]) ? 1 : 2, x]); }
  return hit.sort((a, b) => a[0] - b[0]).map(x => x[1]);
};
export function Picker({ type, value, onChange, text, id, required, invalid, onNew, autofocus }) {
  const src = SOURCES[type], r = useApi(src.url || null);
  const list = src.list ? src.list() : (src.pick ? src.pick(r.data || { list: [] }) : r.data) || [];
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [at, setAt] = useState(0);
  const box = useRef(), input = useRef();
  const now = list.find(x => x.id === value);
  const shown = useMemo(() => filterList(list, q, x => `${x.name} ${src.extra ? src.extra(x) : ''}`).slice(0, 60), [list, q]);
  useEffect(() => { if (!open) return; // Close after the click has landed: closing earlier shifts the page and the click misses.
    const f = e => { if (!box.current?.contains(e.target)) setTimeout(() => setOpen(false), 0); }; document.addEventListener('pointerup', f); return () => document.removeEventListener('pointerup', f); }, [open]);
  const choose = x => { onChange(x ? x.id : null, x); setOpen(false); setQ(''); input.current?.blur(); };
  const key = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt(a => Math.min(a + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(a => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && open) { e.preventDefault(); shown[at] ? choose(shown[at]) : onNew && q && onNew(q, choose); }
    else if (e.key === 'Tab') setOpen(false);
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQ(''); }
  };
  return html`<div class=${cls('picker', open && 'open', invalid && 'invalid')} ref=${box}><input ref=${input} id=${id} type="text" role="combobox" aria-expanded=${open} aria-autocomplete="list" autocomplete="off" spellcheck=${false} data-focus=${autofocus}
      placeholder=${src.none} value=${open ? q : now ? now.name : value && text ? text : ''} onFocus=${() => { setOpen(true); setAt(0); }} onClick=${() => setOpen(true)} onInput=${e => { setQ(e.target.value); setAt(0); setOpen(true); }} onKeyDown=${key} />
    ${value && !required ? html`<button type="button" class="x" aria-label="Clear" onClick=${() => choose(null)}><${Icon} n="x" s=${15} /></button>` : html`<${Icon} n="chevron-down" s=${16} />`}
    ${open && html`<ul role="listbox">${shown.map((x, i) => html`<li key=${x.id} role="option" aria-selected=${i === at} class=${i === at ? 'at' : ''} onPointerMove=${() => at !== i && setAt(i)} onMouseDown=${e => { e.preventDefault(); choose(x); }}><b>${x.name}</b><small>${src.sub(x)}</small></li>`)}
      ${!shown.length && html`<li class="none">${r.loading ? 'Loading…' : 'Nothing matches'}</li>`}${onNew && q.length > 1 && html`<li class="new" onMouseDown=${e => { e.preventDefault(); setOpen(false); onNew(q, choose); }}><${Icon} n="plus" s=${15} /> Use “${q}”</li>`}</ul>`}</div>`;
}

// --------------------------------------------------------------------- forms
export function Field({ f, value, set, error, all }) {
  const id = 'f-' + f.name, bad = !!error, base = { id, name: f.name, 'aria-invalid': bad, 'aria-describedby': error || f.hint ? id + '-h' : null, 'data-focus': f.focus };
  let c;
  if (SOURCES[f.type]) c = html`<${Picker} type=${f.type} id=${id} value=${value} text=${f.text} onChange=${set} required=${f.required} invalid=${bad} onNew=${f.onNew} autofocus=${f.focus} />`;
  else if (f.type === 'long') c = html`<textarea ...${base} rows=${f.rows || 3} value=${value ?? ''} placeholder=${f.placeholder} onInput=${e => set(e.target.value)}></textarea>`;
  else if (f.type === 'toggle') return html`<label class="toggle" for=${id}><input type="checkbox" ...${base} checked=${!!value} onChange=${e => set(e.target.checked ? 1 : 0)} /><i></i><span>${f.label}${f.hint && html`<small>${f.hint}</small>`}</span></label>`;
  else if (f.type === 'choice') return html`<fieldset class="choice"><legend>${f.label}</legend><div>${f.options.map(([v, l]) => html`<label class=${value === v ? 'on' : ''}><input type="radio" name=${f.name} checked=${value === v} onChange=${() => set(v)} />${l}</label>`)}</div>${error && html`<small class="err">${error}</small>`}</fieldset>`;
  else if (f.type === 'select') c = html`<select ...${base} value=${value ?? ''} onChange=${e => set(e.target.value)}>${f.options.map(([v, l]) => html`<option value=${v} selected=${v === value}>${l}</option>`)}</select>`;
  else if (f.type === 'number') c = html`<span class="stepper"><button type="button" tabindex="-1" aria-label="Less" onClick=${() => set(Math.max(f.min ?? 0, +(((+value || 0) - 1).toFixed(3))))}><${Icon} n="minus" s=${15} /></button><input type="text" inputmode="decimal" ...${base} value=${value ?? ''} placeholder=${f.placeholder} onFocus=${e => e.target.select()} onInput=${e => set(e.target.value)} /><button type="button" tabindex="-1" aria-label="More" onClick=${() => set(+(((+value || 0) + 1).toFixed(3)))}><${Icon} n="plus" s=${15} /></button></span>`;
  else c = html`<input ...${base} type=${{ datetime: 'datetime-local', date: 'date', password: 'password', time: 'time' }[f.type] || 'text'} value=${value ?? ''} placeholder=${f.placeholder} list=${f.list ? id + '-l' : null} autocomplete=${f.autocomplete || 'off'} onInput=${e => set(e.target.value)} />${f.list && html`<datalist id=${id + '-l'}>${f.list.map(o => html`<option value=${o} />`)}</datalist>`}`;
  return html`<div class=${cls('field', f.half && 'half')}><label for=${id}>${f.label}</label>${c}${error ? html`<small class="err" id=${id + '-h'}>${error}</small>` : f.hint && html`<small id=${id + '-h'}>${f.hint}</small>`}</div>`;
}
export function Form({ fields, initial = {}, submit, label = 'Save', cancel, extra, danger, top }) {
  const start = useMemo(() => Object.fromEntries(fields.map(f => [f.name, initial[f.name] ?? f.value ?? null])), []);
  const [v, setV] = useState(start), [err, setErr] = useState({}), [busy, setBusy] = useState(false), ref = useRef();
  const set = (k, x) => { setV(o => ({ ...o, [k]: x })); setErr(e => ({ ...e, [k]: null, _: null })); };
  const shown = fields.filter(f => !f.show || f.show(v));
  const save = async e => {
    e?.preventDefault();
    const miss = Object.fromEntries(shown.filter(f => f.required && (v[f.name] === null || v[f.name] === undefined || String(v[f.name]).trim() === '')).map(f => [f.name, 'This is needed']));
    if (Object.keys(miss).length) { setErr(miss); ref.current.querySelector('#f-' + Object.keys(miss)[0])?.focus(); return; }
    setBusy(true);
    try {
      const out = Object.fromEntries(shown.map(f => [f.name, v[f.name]]));
      const diff = Object.fromEntries(Object.entries(out).filter(([k, x]) => (x ?? '') !== (start[k] ?? '')));
      await submit(out, diff);
    } catch (x) { setErr({ [x.field || '_']: x.message, _more: x }); if (x.field) ref.current?.querySelector('#f-' + x.field)?.focus(); }
    setBusy(false);
  };
  return html`<form ref=${ref} onSubmit=${save} novalidate><div class="body fields">${top}${shown.map(f => f.render ? f.render(v, set) : html`<${Field} key=${f.name} f=${f} value=${v[f.name]} set=${x => { set(f.name, x); f.then?.(x, set, v); }} error=${err[f.name]} all=${v} />`)}
    ${(err._ || (err._more && !shown.some(f => f.name === err._more.field))) && html`<div class="alert bad" role="alert"><${Icon} n="triangle-alert" /><span>${err._ || err._more.message}${err._more?.slots?.length ? html`<span class="slots">${err._more.slots.map(s => html`<button type="button" onClick=${() => { set('start', s.start); set('end', s.end); setErr({}); }}>${when(s.start)}</button>`)}</span>` : null}</span></div>`}
    ${extra && extra(v, set)}</div>
    <footer>${danger}${cancel && html`<${Btn} onClick=${cancel}>Cancel</${Btn}>`}<button class="btn main" type="submit" disabled=${busy}>${busy ? 'Saving…' : label}</button></footer></form>`;
}
export const openForm = (title, props, opts = {}) => openDialog(close => html`<${Form} ...${props} cancel=${() => close()} submit=${async (v, d) => { const r = await props.submit(v, d); close(r ?? true); }} />`, { title, ...opts });

// ------------------------------------------------------------- notes & files
const MD_LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+|#\/[^\s)]*)\)/;
function inline(s) {
  const out = []; let m;
  const rx = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|@[\w.-]+)/;
  while ((m = rx.exec(s))) {
    if (m.index) out.push(s.slice(0, m.index));
    const t = m[0], l = MD_LINK.exec(t);
    out.push(l ? h('a', { href: l[2], ...(l[2][0] === '#' ? {} : { target: '_blank', rel: 'noopener noreferrer' }) }, l[1]) : t.startsWith('**') ? h('strong', null, t.slice(2, -2)) : t[0] === '`' ? h('code', null, t.slice(1, -1)) : t[0] === '*' ? h('em', null, t.slice(1, -1)) : t[0] === '@' ? h('b', { class: 'at-name' }, t) : t);
    s = s.slice(m.index + t.length);
  }
  if (s) out.push(s);
  return out;
}
export function Md({ text }) {           // builds elements, never raw HTML, so pasted text can't run anything
  const out = []; let list = null, code = null, para = [];
  const flushP = () => { if (para.length) { out.push(h('p', null, para.flatMap((l, i) => i ? [h('br'), ...inline(l)] : inline(l)))); para = []; } };
  const flushL = () => { if (list) { out.push(h(list.t, null, list.i.map(x => h('li', null, inline(x))))); list = null; } };
  for (const l of (text || '').split('\n')) {
    if (l.startsWith('```')) { if (code) { out.push(h('pre', null, code.join('\n'))); code = null; } else { flushP(); flushL(); code = []; } continue; }
    if (code) { code.push(l); continue; }
    let m;
    if ((m = /^(#{1,3})\s+(.*)/.exec(l))) { flushP(); flushL(); out.push(h('h' + (m[1].length + 1), null, inline(m[2]))); }
    else if ((m = /^\s*(?:[-*]|(\d+)[.)])\s+(.*)/.exec(l))) { flushP(); const t = m[1] ? 'ol' : 'ul'; if (list?.t !== t) { flushL(); list = { t, i: [] }; } list.i.push(m[2]); }
    else if (!l.trim()) { flushP(); flushL(); } else { flushL(); para.push(l); }
  }
  if (code) out.push(h('pre', null, code.join('\n')));
  flushP(); flushL();
  return html`<div class="md">${out}</div>`;
}
export function Notes({ entity, id, kinds, title = 'Notes', placeholder = 'Write a note. Use @username to tell someone.' }) {
  const r = useApi(`/api/notes/${entity}/${id}`), [t, set] = useState(''), [kind, setKind] = useState(kinds?.[0]?.[0] || 'note'), [busy, setBusy] = useState(false);
  const add = async () => { if (!t.trim()) return; setBusy(true); try { await send('POST', `/api/notes/${entity}/${id}`, { body: t, kind }, 'Note'); set(''); } catch (e) { oops(e); } setBusy(false); };
  return html`<section class="notes"><h3>${title}</h3><div class="note-new"><textarea rows="2" aria-label=${title} value=${t} placeholder=${placeholder} onInput=${e => set(e.target.value)} onKeyDown=${e => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && add()}></textarea>
    <div class="row">${kinds && html`<select aria-label="Type" value=${kind} onChange=${e => setKind(e.target.value)}>${kinds.map(([k, l]) => html`<option value=${k}>${l}</option>`)}</select>`}<${Btn} kind="main small" onClick=${add} disabled=${!t.trim() || busy}>Add</${Btn}></div></div>
    ${(r.data || []).map(x => html`<article key=${x.id}><${Avatar} name=${x.who || '?'} color=${x.color} s=${26} /><div><header><b>${x.who}</b> <span>${ago(x.ts)}</span>${x.kind !== 'note' && html` <${Tag}>${x.kind}</${Tag}>`}
      ${x.user_id === me().id && html`<button type="button" class="x" aria-label="Edit note" onClick=${() => openForm('Edit note', { initial: { body: x.body }, fields: [{ name: 'body', label: 'Note', type: 'long', rows: 5, required: true, focus: true }], submit: v => patch('/api/notes/' + x.id, v) })}><${Icon} n="pencil" s=${14} /></button>`}${(x.user_id === me().id || can('item.edit')) && html`<button type="button" class="x" aria-label="Delete note" onClick=${async () => { if (await confirmBox('Delete this note?', 'It can’t be brought back.', 'Delete', true)) del('/api/notes/' + x.id).catch(oops); }}><${Icon} n="trash-2" s=${14} /></button>`}</header><${Md} text=${x.body} /></div></article>`)}</section>`;
}
export async function shrink(file) {      // phone photos: 1600 px is plenty, and re-drawing drops the location tag
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) }), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .85));
    return new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { return file; }
}
export async function upload(entity, id, files) {
  const fd = new FormData();
  for (const f of files) fd.append('file', await shrink(f));
  return call('POST', `/api/files/${entity}/${id}`, fd, { timeout: 120000 });
}
export function Files({ entity, id, title = 'Photos and files' }) {
  const r = useApi(`/api/files/${entity}/${id}`), ref = useRef(), [busy, setBusy] = useState(false);
  const add = async list => { if (!list.length) return; setBusy(true); try { await upload(entity, id, [...list].slice(0, 8)); } catch (e) { oops(e); } setBusy(false); if (ref.current) ref.current.value = ''; };
  const pics = (r.data || []).filter(f => f.mime.startsWith('image/')), rest = (r.data || []).filter(f => !f.mime.startsWith('image/'));
  const rm = async f => { if (await confirmBox('Remove this file?', f.name, 'Remove', true)) del('/api/files/' + f.id).catch(oops); };
  return html`<section class="files" onDragOver=${e => e.preventDefault()} onDrop=${e => { e.preventDefault(); add(e.dataTransfer.files); }}><h3>${title}</h3>
    ${pics.length > 0 && html`<div class="pics">${pics.map(f => html`<figure key=${f.id}><a href=${`/api/file/${f.id}`} target="_blank" rel="noopener"><img src=${`/api/file/${f.id}`} alt=${f.name} loading="lazy" /></a>${(can('item.edit') || f.who === me().name) && html`<button type="button" class="x" aria-label=${'Remove ' + f.name} onClick=${() => rm(f)}><${Icon} n="x" s=${14} /></button>`}</figure>`)}</div>`}
    ${rest.map(f => html`<div class="file" key=${f.id}><${Icon} n="file-text" /><a href=${`/api/file/${f.id}?dl=1`}>${f.name}</a><small>${size(f.size)}</small><button type="button" class="x" aria-label=${'Remove ' + f.name} onClick=${() => rm(f)}><${Icon} n="x" s=${14} /></button></div>`)}
    <input ref=${ref} type="file" multiple hidden onChange=${e => add(e.target.files)} /><${Btn} kind="small" icon=${app.surface === 'pocket' ? 'camera' : 'paperclip'} busy=${busy} onClick=${() => ref.current.click()}>${busy ? 'Adding…' : app.surface === 'pocket' ? 'Add a photo or file' : 'Add photos or files'}</${Btn}></section>`;
}
export const Crash = ({ error, reset }) => html`<div class="page"><${Empty} icon="triangle-alert" title="This page hit a problem" action=${html`<${Btn} kind="main" onClick=${reset}>Try again</${Btn}>`}>${String(error?.message || error)}</${Empty}></div>`;
export const copy = async t => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Select the text and copy it by hand', { bad: true }); } };
