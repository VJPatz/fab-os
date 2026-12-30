// First-run setup, sign-in and "choose your own password", shared by both apps.
import { html, app, useState, useEffect, post, refreshState, clearCache, on, oops } from './lib.js';
import { Form, Loading, openForm } from './ui.js';
import { passwordShown } from './forms.js';

const Frame = ({ over, title, text, children }) => html`<main class="gate"><div><div class="brand">Fab OS</div><p class="over">${over}</p><h1>${title}</h1>${text && html`<p class="soft">${text}</p>`}${children}<p class="made">Built by Vijay P${app.state?.source && html` · <a href=${app.state.source} target="_blank" rel="noopener">Source code</a>`}</p></div></main>`;
const pwField = { name: 'password', label: 'Password', type: 'password', required: true, hint: 'At least 10 characters. A short sentence works well.', autocomplete: 'new-password' };

export function Gate({ children }) {
  const [s, set] = useState(app.state), [err, setErr] = useState(null), [must, setMust] = useState(false);
  const load = async () => { try { setErr(null); set({ ...await refreshState() }); } catch (e) { setErr(e); } };
  useEffect(() => { load(); return on(t => { if (t === 'signed-out' && app.state?.stage === 'ready') { app.state = { stage: 'login' }; load(); } if (t === 'must-change') setMust(true); if (t === 'state') set({ ...app.state }); }); }, []);
  if (err && !s) return html`<${Frame} over="Not connected" title="Can’t reach Fab OS" text="Check your internet connection. If other sites open, your network may be blocking this one."><button class="btn main" type="button" onClick=${load}>Try again</button></${Frame}>`;
  if (!s) return html`<${Loading} />`;
  if (s.stage === 'setup') return html`<${Setup} done=${load} />`;
  if (s.stage === 'enter') return html`<${Frame} over="Fab OS" title="Sign in with your email" text="You’ll get a code by email. Type it in and you’re back."><a class="btn main" href=${'/api/enter' + (app.surface === 'pocket' ? '?m=1' : '')}>Continue</a></${Frame}>`;
  if (s.stage === 'stranger') return html`<${Stranger} s=${s} done=${load} />`;
  if (s.stage === 'login' && s.demo) return html`<${Demo} s=${s} done=${load} />`;
  if (s.stage === 'login') return html`<${Frame} over=${s.lab || 'Your lab'} title="Sign in"><${Form} label="Sign in" fields=${[{ name: 'username', label: 'Username', type: 'text', required: true, focus: true, autocomplete: 'username' }, { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password' }]}
    submit=${async v => { await post('/api/login', v); clearCache(); await load(); }} /><p class="faint" style=${{ marginTop: '20px', fontSize: '13.5px' }}>Forgot it? An admin can give you a new one. <button type="button" class="link" onClick=${() => recover(false)}>I’m the lead and I’m locked out</button></p></${Frame}>`;
  if (s.me?.must_change || must) return html`<${Frame} over=${`Hello, ${s.me.name.split(' ')[0]}`} title="Choose your own password" text="The one you were given works only once."><${Form} label="Save and continue" fields=${[{ name: 'current', label: 'Password you were given', type: 'password', required: true, autocomplete: 'current-password' }, { ...pwField, label: 'New password' }]}
    submit=${async v => { await post('/api/me/password', v); setMust(false); await load(); }} /></${Frame}>`;
  return children(s);
}
const recover = email => openForm('Get back in', { label: email ? 'Link my email' : 'Give me a new password', top: html`<p class="lead-in">Use the setup code you chose when you put Fab OS online.</p>`, fields: [{ name: 'username', label: 'Your username', type: 'text', required: true, focus: true }, { name: 'code', label: 'Setup code', type: 'password', required: true, autocomplete: 'off' }],
  submit: async v => { const r = await post('/api/recover', v, { quiet: true }); if (r.password) passwordShown('yourself', v.username, r.password); else location.reload(); return r; } });
const Stranger = ({ s }) => html`<${Frame} over=${s.lab} title="You’re not on the team yet" text=${`You signed in as ${s.email}. Ask an admin to add that email to you in Fab OS, under Team.`}><div class="row"><a class="btn main" href="/cdn-cgi/access/logout">Use another email</a><button type="button" class="btn" onClick=${() => recover(true)}>I’m the lead</button></div></${Frame}>`;
function Demo({ s, done }) {
  const [busy, setBusy] = useState(''), as = async u => { setBusy(u); try { await post('/api/login', { username: u, password: 'workshop-demo-2027' }); clearCache(); await done(); } catch (e) { oops(e); } setBusy(''); };
  return html`<${Frame} over=${`${s.lab} · public demo`} title="Pick who you are" text="The programs, people and numbers are made up. Try anything: it all resets every day. Other visitors can see what you type, so don’t enter anything private.">
    <ul class="demo-who">${[['asha', 'Asha, the lead', 'Sees every program, makes the decisions'], ['kabir', 'Kabir, an admin', 'Sets up programs, budgets and partners'], ['meera', 'Meera, a trainer', 'Runs the school program and mentors learners'], ['dev', 'Dev, a student mentor', 'Does tasks, takes parts, books machines']].map(([u, t, d]) => html`<li key=${u}><button type="button" disabled=${!!busy} onClick=${() => as(u)}><b>${busy === u ? 'Opening…' : t}</b><small>${d}</small></button></li>`)}</ul></${Frame}>`;
}
function Setup({ done }) {
  const s = app.state;
  return html`<${Frame} over="Two minutes to set up" title="Run your programs from here" text="This makes the first account. You’ll be the lead, and you can add your team next.">
    <${Form} label="Set up the lab" fields=${[{ name: 'lab_name', label: 'Lab name', type: 'text', required: true, focus: true }, { name: 'name', label: 'Your name', type: 'text', required: true, autocomplete: 'name' }, { name: 'username', label: 'Username', type: 'text', required: true, hint: 'Small letters and numbers', autocomplete: 'username' }, ...(s?.access ? [] : [pwField]),
      { name: 'code', label: 'Setup code', type: 'password', required: true, hint: 'The secret you chose when you put Fab OS online', autocomplete: 'off' }, { name: 'starter', label: 'Add starter checklists and safety pages', type: 'toggle', value: 1 }]}
      submit=${async v => { await post('/api/setup', { ...v, username: v.username.toLowerCase().trim() }); await done(); }} /></${Frame}>`;
}
export const theme = v => { try { if (v) localStorage.setItem('fabos-theme', v); v ||= localStorage.getItem('fabos-theme') || 'light'; } catch { v ||= 'light'; } document.documentElement.dataset.theme = v === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : v; return v; };
theme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => theme());
