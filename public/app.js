import { html, render, Icon, useState, useEffect, useRef, useApi, useRoute, useErrorBoundary, app, on, get, post, go, cls, can, me, ago, first, toast, pulse, clearCache, Fragment } from '/shared/lib.js';
import { Btn, A, Dialogs, Toasts, Avatar, Crash, Empty, openDialog } from '/shared/ui.js';
import { Gate } from '/shared/gate.js';
import { useAsk, AskBar, AskCard } from '/shared/ask.js';
import { signOut } from '/shared/forms.js';
import * as S from './stock.js';
import * as M from './machines.js';
import * as W from './work.js';
import * as X from './more.js';
import * as P from './programs.js';
import { Page } from './kit.js';

const NAV = [['/', 'Home', ['']], ['/programs', 'Programs', ['programs']], ['/tasks', 'Work', ['tasks', 'projects', 'calendar']], ['/people', 'People', ['people'], 'program.run'], ['/ventures', 'Ideas', ['ventures'], 'venture.view'], ['/impact', 'Impact', ['impact', 'reports'], 'report'], ['/resources', 'Resources', ['resources', 'stock', 'items', 'places', 'kits', 'counts', 'labels', 'tidy', 'buying', 'machines', 'tickets', 'library', 'checklists']]];
const Missing = () => html`<${Page} title="Nothing here"><${Empty} icon="search" title="That page doesn’t exist" action=${html`<${Btn} kind="main" onClick=${() => go('/')}>Go home</${Btn}>`} /></${Page}>`;

function view(r) {
  const [a, b] = r.parts, id = /^\d+$/.test(b || '') ? b : null, p = { ...r, id, key: r.path };
  if (!a) return html`<${P.Home} />`;
  if (a === 'programs' && id) return html`<${P.Program} ...${p} key=${'g' + id} />`;
  if (a === 'stock') return b === 'loans' ? html`<${S.Loans} />` : html`<${S.Stock} ...${p} key="stock" />`;
  if (id) { const V = { items: S.Item, places: S.Place, kits: S.Kit, counts: S.Count, buying: S.Req, machines: M.Machine, projects: W.Project, ventures: W.Venture, library: X.Article }[a]; if (V) return html`<${V} ...${p} />`; }
  if (a === 'machines' && b) return b === 'bookings' ? html`<${M.Bookings} />` : b === 'care' ? html`<${M.Care} />` : html`<${Missing} />`;
  const sub = { 'programs/timeline': P.Timeline, 'programs/risks': can('report') && P.Risks, 'people/mentors': P.Mentors, 'people/partners': P.Partners }[a + '/' + b];
  if (sub) return html`<${sub} />`;
  if (b && a !== 'settings') return html`<${Missing} />`;
  const V = { places: S.Places, kits: S.Kits, counts: S.Counts, labels: S.Labels, tidy: S.Tidy, buying: S.Buying, machines: M.Machines, tickets: M.Tickets, projects: W.Projects, tasks: W.Tasks, programs: P.Programs, people: P.Learners, impact: P.Impact, resources: P.Resources, ventures: W.Ventures, library: X.Library, checklists: X.Checklists, calendar: X.Calendar, team: X.Team, reports: X.Reports, settings: X.Settings, me: X.Me }[a];
  return V ? html`<${V} ...${p} key=${a === 'settings' ? r.path : a} />` : html`<${Missing} />`;
}
function Safe({ children, at }) {
  const [e, reset] = useErrorBoundary(err => console.error(err));
  useEffect(() => { e && reset(); }, [at]);
  return e ? html`<${Crash} error=${e} reset=${reset} />` : children;
}
function Pop({ label, button, children, wide }) {
  const [open, set] = useState(false), ref = useRef();
  useEffect(() => { if (!open) return; const f = e => { if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current.contains(e.target)) set(false); }, g = () => set(false); document.addEventListener('pointerdown', f); document.addEventListener('keydown', f); addEventListener('hashchange', g); return () => { document.removeEventListener('pointerdown', f); document.removeEventListener('keydown', f); removeEventListener('hashchange', g); }; }, [open]);
  return html`<div class="pop" ref=${ref}><button type="button" class="nav-btn" aria-label=${label} aria-expanded=${open} onClick=${() => set(!open)}>${button}</button>${open && html`<div class=${cls('pop-in', wide && 'wide')}>${children(() => set(false))}</div>`}</div>`;
}
function Notices() {
  const r = useApi('/api/notices'), read = id => post('/api/notices/read', id ? { id } : {}, { quiet: true }).then(x => { app.state.unread = x.unread; pulse(); r.reload(); });
  return html`<header><b>Notifications</b>${app.state.unread > 0 && html`<button type="button" class="link" onClick=${() => read()}>Mark all read</button>`}</header>${r.data?.length ? html`<ul class="rows">${r.data.map(x => html`<li key=${x.id} class=${x.read ? '' : 'new'}><a href=${'#' + (x.link || '/')} onClick=${() => !x.read && read(x.id)}><span><b>${x.text}</b><small>${ago(x.ts)}</small></span></a></li>`)}</ul>` : html`<p class="soft pad">Nothing new.</p>`}`;
}
function AskBox({ close }) {
  const a = useAsk();
  return html`<div class="body askbox"><${AskBar} a=${a} id="ask2" autofocus placeholder="Search, or say what you need" />${a.r ? html`<${AskCard} a=${a} onClose=${() => close()} />` : html`<p class="faint">Try “how is my program going”, “what’s at risk” or “book the laser tomorrow 3 to 5”.</p>`}</div>`;
}
let asking = false;
export const openAsk = async () => { if (asking || document.querySelector('dialog[open]')) return; asking = true; await openDialog(close => html`<${AskBox} close=${close} />`, { wide: true, title: 'Ask or search' }); asking = false; };

function Shell() {
  const r = useRoute(), top = r.parts[0] || '', [, bump] = useState(0), [online, setOnline] = useState(app.online);
  useEffect(() => on((t, v) => { if (t === 'state') bump(x => x + 1); if (t === 'online') setOnline(v); }), []);
  useEffect(() => { const f = e => { if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) { e.preventDefault(); openAsk(); } }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);
  useEffect(() => { const h1 = document.querySelector('h1'); document.title = (h1 ? h1.textContent.slice(0, 50) + ' · ' : '') + 'Fab OS'; });
  const out = async () => { const leave = await signOut(); clearCache(); leave(); };
  return html`<a class="skip" href="#main" onClick=${e => { e.preventDefault(); document.querySelector('main')?.setAttribute('tabindex', '-1'); document.querySelector('main')?.focus(); }}>Skip to content</a>
    ${!online && html`<div class="offline" role="status"><${Icon} n="wifi-off" s=${16} /> You’re offline. This is the last loaded data.</div>`}
    ${app.state.demo && html`<div class="demo-bar">Public demo with made-up data. It resets every day.</div>`}
    <header class="bar"><div><${A} to="/" class="logo">Fab OS</${A}><nav aria-label="Main">${NAV.filter(x => !x[3] || can(x[3])).map(([to, l, k]) => html`<${A} to=${to} class=${k.includes(top) ? 'on' : ''} aria-current=${k.includes(top) ? 'page' : null}>${l}</${A}>`)}</nav>
      <div class="tools"><button type="button" class="nav-btn" onClick=${openAsk} aria-label="Ask or search" title="Ask or search ( / )"><${Icon} n="search" s=${19} /></button><${Pop} label=${`Notifications, ${app.state.unread || 0} new`} wide button=${html`<${Icon} n="bell" s=${19} />${app.state.unread > 0 && html`<i class="dot">${app.state.unread > 9 ? '9+' : app.state.unread}</i>`}`}>${() => html`<${Notices} />`}</${Pop}>
        <${Pop} label=${`Menu, ${me().name}`} button=${html`<${Avatar} name=${me().name} color=${me().color} s=${32} />`}>${() => html`<header><b>${me().name}</b></header><ul class="menu">${[['/me', 'user', 'Your page'], ['/calendar', 'calendar', 'Calendar'], ['/checklists', 'list-checks', 'Checklists'], ['/team', 'users', 'Team'], can('settings') && ['/settings', 'settings', 'Settings']].filter(Boolean).map(([to, i, l]) => html`<li><${A} to=${to}><${Icon} n=${i} />${l}</${A}></li>`)}<li><a href="/guide" target="_blank"><${Icon} n="book-open" />User guide</a></li><li><button type="button" onClick=${out}><${Icon} n="log-out" />Sign out</button></li></ul><p class="made">Built by Vijay P${app.state?.source && html` · <a href=${app.state.source} target="_blank" rel="noopener">Source code</a>`}</p>`}</${Pop}></div></div></header>
    <div id="main"><${Safe} at=${r.path}>${view(r)}</${Safe}></div>`;
}
render(html`<${Gate}>${() => html`<${Shell} />`}</${Gate}><${Dialogs} /><${Toasts} />`, document.getElementById('app'));
