// The Ask bar: type or speak, see a card, confirm.
import { html, Icon, useState, useEffect, useRef, app, post, call, send, go, toast, oops, cls, n } from './lib.js';
import { Btn, Form, A, Tag, openDialog } from './ui.js';
import { voiceMode, installVoice, listen, speak } from './voice.js';
import { runAction } from './forms.js';

export function useAsk() {
  const [r, set] = useState(null), [busy, setBusy] = useState(false);
  const ask = async text => {
    if (!text?.trim()) return;
    setBusy(true);
    try {
      const out = await post('/api/ask', { text }, { quiet: true });
      if (out.kind === 'go') { set(null); go(out.link); toast(out.title); } else { set(out); speak(out.speak); }
      setBusy(false); return out;
    } catch (e) { oops(e); }
    setBusy(false);
  };
  return { r, ask, busy, clear: () => set(null) };
}

export function Mic({ onText, onDone, big }) {
  const [live, setLive] = useState(false), stop = useRef(), heard = useRef('');
  useEffect(() => () => stop.current?.(), []);
  const start = async () => {
    if (live) return stop.current?.();
    const v = await voiceMode();
    if (v.mode === 'none') return noVoice();
    if (v.mode === 'install') {
      const yes = await openDialog(close => html`<div class="body"><p>This browser can understand speech on the device itself, without sending it anywhere. It needs a one-time download of a speech pack, which uses the internet once.</p></div><footer><${Btn} onClick=${() => close()}>Not now</${Btn}><${Btn} kind="main" onClick=${() => close(true)}>Download the pack</${Btn}></footer>`, { title: 'Set up private voice' });
      if (!yes) return;
      toast('Getting the speech pack. This can take a minute.');
      try { if (await installVoice(v.lang)) toast('Voice is ready. Tap the mic and speak.'); else throw 0; } catch { toast('The speech pack didn’t install. Check this PC’s internet, or type instead.', { bad: true }); }
      return;
    }
    heard.current = ''; setLive(true);
    stop.current = listen(v, t => { heard.current = t; onText?.(t); }, err => { setLive(false); stop.current = null; if (heard.current) onDone(heard.current); else if (err) toast(err, { bad: true }); });
  };
  return html`<button type="button" class=${cls('mic', live && 'live', big && 'big')} onClick=${start} aria-label=${live ? 'Stop listening' : 'Speak'} title="Speak"><${Icon} n="mic" s=${big ? 28 : 20} /></button>`;
}
const noVoice = () => {
  document.querySelector('.ask input')?.focus();
  openDialog(close => html`<div class="body"><p>${app.surface === 'pocket' ? 'This browser can’t recognise speech on the phone itself, and Fab OS won’t send your voice to the internet without permission.' : 'This browser has no on-device speech. Use Chrome on a computer for private voice.'}</p>
    ${app.surface === 'pocket' && html`<p>Your keyboard’s own mic works well here: tap the box, then the mic key on the keyboard. On Android, add offline speech in the keyboard’s voice typing settings to keep it on the phone.</p>`}<p>The lead can also allow the browser’s online speech in Settings.</p></div><footer><${Btn} kind="main" onClick=${() => close()}>OK</${Btn}></footer>`, { title: 'Speak with your keyboard' });
};

export function AskBar({ a, placeholder, autofocus, id = 'ask' }) {
  const [t, set] = useState(''), ref = useRef();
  useEffect(() => { if (autofocus) ref.current.focus(); }, []);
  const go_ = async text => { ref.current?.blur(); const r = await a.ask(text); if (r) set(''); };
  return html`<form class="ask" role="search" onSubmit=${e => { e.preventDefault(); go_(t); }}><${Icon} n="search" s=${20} /><input ref=${ref} id=${id} data-focus=${autofocus} type="text" enterkeyhint="go" aria-label="Ask Fab OS" placeholder=${placeholder} value=${t} onInput=${e => set(e.target.value)} autocomplete="off" maxlength="300" />
    ${t && html`<button type="submit" class="send" aria-label="Ask"><${Icon} n="arrow-right" /></button>`}<${Mic} onText=${set} onDone=${go_} /></form>`;
}

const TYPES = { long: 'long', datetime: 'datetime' };
export function AskCard({ a, onClose }) {
  const { r, ask, clear } = a, ref = useRef();
  useEffect(() => { if (!r) return; ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); if (r.kind === 'confirm') ref.current?.querySelector('button[type=submit]')?.focus({ preventScroll: true }); }, [r]);   // type, Enter, Enter
  if (!r) return null;
  const close = () => { clear(); onClose?.(); };
  const doIt = async v => {
    const x = r.action, body = { ...x.body, ...v };
    const out = await send(x.method, x.url, body, r.title);
    if (!out.queued) toast(x.done, out.batch ? { undo: out.batch } : {});
    if (out.warning) toast(out.warning, { bad: true });
    close();
  };
  return html`<section class=${cls('card-ask', r.tone, r.kind)} ref=${ref} aria-live="polite"><header><div>${r.heard && r.kind !== 'help' && html`<small class="heard">“${r.heard}”</small>`}<h2>${r.title}</h2></div><button type="button" class="x" aria-label="Close" onClick=${close}><${Icon} n="x" /></button></header>
    ${r.text && html`<p>${r.text}</p>`}
    ${r.kind === 'confirm' && html`${r.warn && html`<div class="alert warn"><${Icon} n="triangle-alert" /><span>${r.warn}</span></div>`}<${Form} key=${r.heard + r.title} fields=${r.fields.map(f => ({ ...f, half: ['number', 'date', 'datetime', 'project', 'toggle', 'user'].includes(f.type), show: f.name === 'due' && r.fields.some(x => x.name === 'borrow') ? v => v.borrow : null }))} submit=${doIt} label=${r.action.label} cancel=${close} />`}
    ${r.kind === 'choose' && html`<ul class="rows">${r.options.map(o => html`<li key=${o.ask}><button type="button" onClick=${() => ask(o.ask)}><span><b>${o.label}</b><small>${o.sub}</small></span><${Icon} n="chevron-right" /></button></li>`)}</ul>`}
    ${r.kind === 'help' && html`<div class="examples">${r.groups.map(g => html`<div key=${g.name}><h3>${g.name}</h3>${g.examples.map(e => html`<button type="button" onClick=${() => ask(e)}>${e}</button>`)}</div>`)}</div>`}
    ${r.rows?.length > 0 && html`<ul class="rows">${r.rows.map((x, i) => { const inner = html`<span><b>${x.title}</b>${x.sub && html`<small>${x.sub}</small>`}</span>${x.badge && html`<${Tag} tone=${/urgent|down|overdue|late|short|fix|blocked|at risk|high|over$/.test(x.badge) ? 'bad' : /^ok|done|on track|^met/.test(x.badge) ? 'good' : /soon|check|not|watch|behind|medium/.test(x.badge) ? 'warn' : ''}>${x.badge}</${Tag}>`}<${Icon} n="chevron-right" s=${16} />`;
      return html`<li key=${i}>${x.ask ? html`<button type="button" onClick=${() => ask(x.ask)}>${inner}</button>` : html`<a href=${'#' + x.link} onClick=${close}>${inner}</a>`}</li>`; })}</ul>`}
    ${(r.more?.length || r.actions?.length || (r.link && r.kind === 'answer')) && html`<footer>${r.actions?.map(x => html`<${Btn} kind="main small" onClick=${() => runAction(x)}>${x.label}</${Btn}>`)}${r.more?.map(x => html`<${Btn} kind="small" onClick=${() => ask(x.ask)}>${x.label}</${Btn}>`)}${r.link && html`<a class="btn small" href=${'#' + r.link} onClick=${close}>Open</a>`}</footer>`}</section>`;
}
