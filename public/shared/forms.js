// Every "do something" dialog, used by both apps.
import { html, Icon, app, call, get, post, patch, del, send, toast, oops, n, can, me, today, addDays, iso, when, KIND, ROLE, go, useState, useEffect, plural, refreshState } from './lib.js';
import { openForm, openDialog, confirmBox, erase, closeDialog, Btn, upload, shrink, copy, Picker } from './ui.js';

const loanDays = () => +(app.state?.settings?.loan_days || 7);

export function takeForm(item, opts = {}) {
  return openForm(item ? `Take ${item.name}` : 'Take something', {
    label: 'Take it', initial: { qty: 1, item_id: item?.id, borrow: item ? item.returnable : 0, due: addDays(today(), loanDays()), ...opts },
    fields: [
      ...(item ? [] : [{ name: 'item_id', label: 'Item', type: 'item', required: true, focus: true, then: (id, s) => get('/api/items/' + id).then(i => s('borrow', i.returnable)).catch(() => {}) }]),
      { name: 'qty', label: 'How many', type: 'number', required: true, focus: !!item },
      { name: 'project_id', label: 'For which project', type: 'project' },
      { name: 'borrow', label: 'I’ll bring it back', type: 'toggle', hint: 'Off means it gets used up' },
      { name: 'due', label: 'Back by', type: 'date', show: v => v.borrow }, { name: 'person', label: 'Taking it for someone else?', type: 'text', placeholder: 'Their name', show: v => v.borrow },
    ],
    submit: async v => {
      const r = await send('POST', '/api/stock/take', { ...v, item_id: v.item_id || item.id }, `Took ${n(v.qty)} × ${item?.name || 'item'}`);
      if (!r.queued) { toast(`Took ${n(v.qty)} × ${r.item.name}`, { undo: r.batch }); if (r.warning) toast(r.warning, { bad: true }); }
      return r;
    },
  });
}
export const addStockForm = item => openForm(item ? `Add ${item.name}` : 'Add stock', {
  label: 'Add to stock', initial: { qty: 1, item_id: item?.id, reason: can('stock.receive') ? 'restock' : 'putback', location_id: item?.stock?.[0]?.location_id, bin: item?.stock?.[0]?.bin },
  fields: [...(item ? [] : [{ name: 'item_id', label: 'Item', type: 'item', required: true, focus: true }]), { name: 'qty', label: 'How many', type: 'number', required: true, focus: !!item },
    { name: 'reason', label: 'Why', type: 'choice', options: can('stock.receive') ? [['restock', 'New stock'], ['putback', 'Unused, putting back'], ['found', 'Found some']] : [['putback', 'Unused, putting back']] },
    { name: 'location_id', label: 'Where it goes', type: 'location', hint: item ? '' : 'Leave empty to use its usual place' }, { name: 'bin', label: 'Drawer or shelf', type: 'text' }],
  submit: async v => { const r = await send('POST', '/api/stock/add', { ...v, item_id: v.item_id || item.id }, 'Added stock'); if (!r.queued) toast(`Added ${n(v.qty)} × ${r.item.name}`, { undo: r.batch }); return r; },
});
export const returnForm = ln => openForm(`Return ${ln.item}`, {
  label: 'Return it', initial: { qty: ln.left, condition: 'ok' },
  top: html`<p class="lead-in">Goes back to <b>${ln.location}${ln.bin ? ', ' + ln.bin : ''}</b></p>`,
  fields: [{ name: 'qty', label: `How many (of ${n(ln.left)})`, type: 'number', required: true, show: () => ln.left > 1 }, { name: 'condition', label: 'Condition', type: 'choice', options: [['ok', 'Good'], ['damaged', 'Damaged'], ['lost', 'Lost']] },
    { name: 'note', label: 'What happened', type: 'long', show: v => v.condition !== 'ok' }],
  submit: async v => { const r = await send('POST', `/api/loans/${ln.id}/return`, { qty: v.qty ?? ln.left, condition: v.condition, note: v.note }, `Returned ${ln.item}`); if (!r.queued) toast(`${ln.item} returned`); },
});
export const extendForm = ln => openForm(`Keep ${ln.item} longer`, { label: 'Extend', initial: { due: addDays(ln.due > today() ? ln.due : today(), 7) }, fields: [{ name: 'due', label: 'New return date', type: 'date', required: true }], submit: v => post(`/api/loans/${ln.id}/extend`, v).then(() => toast('Extended')) });
export const moveForm = (item, from) => openForm(`Move ${item.name}`, {
  label: 'Move', initial: { stock_id: String((from || item.stock[0]).id), qty: (from || item.stock[0]).qty || 1 },
  fields: [{ name: 'stock_id', label: 'From', type: 'select', options: item.stock.map(s => [String(s.id), `${s.location}${s.bin ? ', ' + s.bin : ''} (${s.qty === null ? 'not counted' : n(s.qty)})`]) }, { name: 'qty', label: 'How many', type: 'number', required: true }, { name: 'location_id', label: 'To', type: 'location', required: true }, { name: 'bin', label: 'Drawer or shelf', type: 'text' }],
  submit: async v => { const r = await post('/api/stock/move', { ...v, item_id: item.id, stock_id: +v.stock_id }); toast('Moved', { undo: r.batch }); },
});
export const countForm = (item, s) => openForm(s ? `Count at ${s.location}` : `Add a place for ${item.name}`, {
  label: 'Save count', initial: { qty: s?.qty, location_id: s?.location_id, bin: s?.bin },
  fields: [...(s ? [] : [{ name: 'location_id', label: 'Place', type: 'location', required: true }, { name: 'bin', label: 'Drawer or shelf', type: 'text' }]), { name: 'qty', label: 'How many are there', type: 'number', focus: true, hint: 'Leave empty if nobody has counted' }, { name: 'note', label: 'Reason for the change', type: 'text' }],
  submit: v => post('/api/stock/set', { item_id: item.id, location_id: v.location_id || s.location_id, bin: v.bin ?? s?.bin ?? '', qty: v.qty, note: v.note }).then(() => toast('Count saved')),
});

export const itemFields = edit => [
  { name: 'name', label: 'Name', type: 'text', required: true, focus: true },
  { name: 'kind', label: 'Type', type: 'choice', options: [['component', 'Component'], ['consumable', 'Consumable'], ['tool', 'Tool']], then: (v, s) => s('returnable', v === 'tool' ? 1 : 0) },
  { name: 'category', label: 'Category', type: 'text', list: app.state.categories, half: true }, { name: 'unit', label: 'Counted in', type: 'text', list: ['pcs', 'm', 'kg', 'g', 'L', 'ml', 'sheets', 'packs', 'rolls', 'sets'], half: true },
  ...(edit ? [] : [{ name: 'qty', label: 'How many now', type: 'number', half: true }]), { name: 'min_qty', label: 'Reorder when it drops to', type: 'number', half: true, hint: 'Use 0 for no alert' },
  ...(edit ? [] : [{ name: 'location_id', label: 'Place', type: 'location', half: true, required: true }, { name: 'bin', label: 'Drawer or shelf', type: 'text', half: true }]),
  { name: 'cost', label: `Cost each (${app.state.settings.currency})`, type: 'text', half: true }, { name: 'vendor', label: 'Bought from', type: 'text', half: true },
  { name: 'returnable', label: 'People bring it back', type: 'toggle' }, { name: 'aliases', label: 'Other names people use', type: 'text', hint: 'Helps search and voice. Separate with commas' },
  { name: 'hazard', label: 'Hazard', type: 'text', list: ['Chemical', 'Lithium battery', 'Lead-acid battery', 'Sharp', 'Mains voltage', 'Hot', 'Flammable'] }, { name: 'notes', label: 'Notes', type: 'long' }];
export async function itemForm(item, start = {}) {
  const r = await openForm(item ? 'Edit item' : 'New item', {
    initial: item || { kind: 'component', unit: 'pcs', category: 'General', ...start }, fields: itemFields(!!item), label: item ? 'Save' : 'Add item',
    submit: async (v, d) => {
      if (item) return patch('/api/items/' + item.id, d);
      try { return await post('/api/items', v); }
      catch (e) { if (e.twin && await confirmBox('Already there', e.message, 'Save anyway')) return post('/api/items', { ...v, force: 1 }); throw e; }
    },
  }, { wide: true });
  if (r?.id && !item) { toast(`${r.name} added as ${r.code}`); go('/items/' + r.id); }
  if (r) refreshState().catch(() => {});
}

export async function ticketForm(start = {}) {
  let photo = null;
  const r = await openForm('Report a problem', {
    label: 'Report it', initial: { severity: 'normal', ...start },
    fields: [...(start.machine_id && start.fixed ? [] : [{ name: 'machine_id', label: 'Machine', type: 'machine', text: start.machine, hint: 'Leave empty for anything else in the lab' }]), { name: 'title', label: 'What’s wrong', type: 'text', required: true, focus: true, placeholder: 'Nozzle clogs after ten minutes' },
      { name: 'severity', label: 'How bad', type: 'choice', options: [['minor', 'Minor'], ['normal', 'Needs a look'], ['stops-work', 'Stops work'], ['safety', 'Safety']] }, { name: 'detail', label: 'What were you doing, what have you tried', type: 'long' }],
    extra: v => html`${['safety', 'stops-work'].includes(v.severity) && (v.machine_id || start.machine_id) && html`<div class="alert warn"><${Icon} n="shield-alert" /><span>This takes the machine out of service until someone closes the report.</span></div>`}
      <label class="btn small filebtn"><${Icon} n="camera" /><span>Add a photo</span><input type="file" accept="image/*" capture=${app.surface === 'pocket' ? 'environment' : null} onChange=${e => { photo = e.target.files[0]; e.target.parentNode.querySelector('span').textContent = photo ? photo.name.slice(0, 24) : 'Add a photo'; }} /></label>`,
    submit: v => send('POST', '/api/tickets', { ...start, ...v, machine_id: v.machine_id || start.machine_id }, `Report: ${v.title}`),
  });
  if (r?.id) { if (photo) await upload('ticket', r.id, [photo]).catch(oops); toast(`Reported as ${r.code}. The admins have been told.`); }
}
const nextHour = () => { const d = new Date(); d.setMinutes(60, 0, 0); return d; };
const stamp = d => `${iso(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
export function bookForm(machine, start) {
  const a = start || stamp(nextHour()), b = new Date(a); b.setHours(b.getHours() + 1);
  return openForm(machine ? `Book ${machine.name}` : 'Book a machine', {
    label: 'Book it', initial: { machine_id: machine?.id, start: a, end: stamp(b) },
    fields: [...(machine ? [] : [{ name: 'machine_id', label: 'Machine', type: 'machine', required: true, focus: true }]), { name: 'start', label: 'From', type: 'datetime', required: true, half: true, then: (v, s) => { const e = new Date(v); if (!isNaN(e)) { e.setHours(e.getHours() + 1); s('end', stamp(e)); } } }, { name: 'end', label: 'To', type: 'datetime', required: true, half: true },
      { name: 'project_id', label: 'Project', type: 'project' }, { name: 'purpose', label: 'What for', type: 'text' }],
    submit: v => post('/api/bookings', { ...v, machine_id: v.machine_id || machine.id }).then(r => { toast(`Booked ${r.machine}, ${when(r.start)}`); return r; }),
  });
}
export const finishBooking = b => openForm(`Finish ${b.machine}`, { label: 'Finish', initial: { used_hours: Math.round((new Date(b.end) - new Date(b.start)) / 36e4) / 10 }, fields: [{ name: 'used_hours', label: 'Hours it actually ran', type: 'number', hint: 'Added to the machine’s meter, which drives maintenance' }], submit: v => patch('/api/bookings/' + b.id, { finish: 1, ...v }).then(() => toast('Hours logged')) });
export const cancelBooking = async b => { if (await confirmBox('Cancel this booking?', `${b.machine}, ${when(b.start)}`, 'Cancel booking', true)) patch('/api/bookings/' + b.id, { cancel: 1 }).then(() => toast('Booking cancelled')).catch(oops); };
export const moveBooking = b => openForm(b.status === 'done' ? `Correct the hours, ${b.machine}` : `Change booking, ${b.machine}`, b.status === 'done' ? { initial: { used_hours: b.used_hours }, fields: [{ name: 'used_hours', label: 'Hours it actually ran', type: 'number', hint: 'The machine’s meter moves by the difference' }], submit: v => patch('/api/bookings/' + b.id, v) }
  : { initial: { start: b.start, end: b.end, project_id: b.project_id, purpose: b.purpose }, fields: [{ name: 'start', label: 'From', type: 'datetime', required: true, half: true }, { name: 'end', label: 'To', type: 'datetime', required: true, half: true }, { name: 'project_id', label: 'Project', type: 'project' }, { name: 'purpose', label: 'What for', type: 'text' }], submit: v => patch('/api/bookings/' + b.id, v) });
export const serviceEdit = s => openForm('Edit this entry', { initial: { kind: s.kind, note: s.note, cost: s.cost ?? '' }, fields: [{ name: 'kind', label: 'Kind', type: 'choice', options: [['service', 'Service'], ['repair', 'Repair'], ['inspection', 'Inspection'], ['consumable', 'Parts changed']] }, { name: 'note', label: 'What was done', type: 'long', required: true, focus: true }, { name: 'cost', label: 'Cost', type: 'text' }], submit: v => patch('/api/services/' + s.id, v),
  danger: html`<${Btn} kind="quiet" onClick=${async () => { if (await confirmBox('Delete this entry?', 'If it ticked off a planned job, that job goes back to when it was last done before.', 'Delete', true)) patch('/api/services/' + s.id, { remove: 1 }).then(() => { toast('Deleted'); closeDialog(); }).catch(oops); }}>Delete</${Btn}>` });
export const ticketEdit = t => openForm(`Edit ${t.code}`, { initial: t, fields: [{ name: 'title', label: 'What’s wrong', type: 'text', required: true, focus: true }, { name: 'severity', label: 'How bad', type: 'choice', options: [['minor', 'Minor'], ['normal', 'Normal'], ['stops-work', 'Stops work'], ['safety', 'Safety']] }, { name: 'assignee_id', label: 'Who’s on it', type: 'user' }, { name: 'detail', label: 'Details', type: 'long' }, ...(t.status === 'closed' ? [{ name: 'fix', label: 'What fixed it', type: 'long' }] : [])], submit: (v, d) => patch('/api/tickets/' + t.id, d),
  danger: html`${t.status === 'closed' && html`<${Btn} kind="quiet" onClick=${() => patch('/api/tickets/' + t.id, { status: 'open' }).then(() => { toast('Open again'); closeDialog(); }).catch(oops)}>Reopen</${Btn}>`}${can('machine.edit') && html`<${Btn} kind="quiet" onClick=${() => erase('/api/tickets/' + t.id, 'Delete this report?', 'For reports made by mistake. If the machine is out of service, it stays that way until someone puts it back.', closeDialog)}>Delete</${Btn}>`}` });
export const serviceForm = (m, plan) => openForm(plan ? plan.title : `Log work on ${m.name}`, {
  label: 'Log it', initial: { kind: 'service', hours: m.hours },
  top: plan?.steps ? html`<ol class="steps">${plan.steps.split('\n').filter(Boolean).map(s => html`<li>${s}</li>`)}</ol>` : null,
  fields: [...(plan ? [] : [{ name: 'kind', label: 'Kind', type: 'choice', options: [['service', 'Service'], ['repair', 'Repair'], ['inspection', 'Inspection'], ['consumable', 'Parts changed']] }]), { name: 'note', label: 'What was done', type: 'long', required: !plan }, { name: 'hours', label: 'Running hours now', type: 'number', half: true }, { name: 'cost', label: 'Cost', type: 'text', half: true }],
  submit: v => post(`/api/machines/${m.id}/service`, { ...v, plan_id: plan?.id }).then(() => toast('Logged')),
});
export async function closeTicket(t) {
  await openForm(`Close ${t.code}`, { label: 'Close report', top: html`<p class="lead-in">${t.title}</p>`, fields: [{ name: 'fix', label: 'What fixed it', type: 'long', required: true, focus: true }, { name: 'cost', label: 'Cost', type: 'text' }], submit: v => patch('/api/tickets/' + t.id, { ...v, status: 'closed' }).then(() => toast('Closed')) });
}
export const taskForm = (task, start = {}) => openForm(task ? 'Edit task' : 'New task', {
  initial: task ? { ...task, priority: String(task.priority) } : { assignee_id: me().id, priority: '2', ...start }, label: task ? 'Save' : 'Add task',
  fields: [{ name: 'title', label: 'Task', type: 'text', required: true, focus: true }, { name: 'assignee_id', label: 'For', type: 'user', half: true }, { name: 'due', label: 'Due', type: 'date', half: true }, ...((task ? me().role === 'intern' : start.project_id || start.program_id) ? [] : [{ name: 'program_id', label: 'Program', type: 'program', half: true }, { name: 'project_id', label: 'Or a project', type: 'project', half: true }]),
    { name: 'priority', label: 'Priority', type: 'choice', options: [['1', 'High'], ['2', 'Normal'], ['3', 'Low']] }, { name: 'detail', label: 'Details', type: 'long' }],
  submit: (v, d) => task ? patch('/api/tasks/' + task.id, d) : send('POST', '/api/tasks', { ...start, ...v }, `Task: ${v.title}`),
  danger: task && html`<${Btn} kind="quiet" icon="trash-2" onClick=${async () => { if (await confirmBox('Delete this task?', task.title, 'Delete', true)) patch(`/api/tasks/${task.id}`, { remove: 1 }).then(() => { toast("Task deleted"); document.querySelector("dialog[open]")?.dispatchEvent(new Event("cancel", { cancelable: true })); }, oops); }}>Delete</${Btn}>`,
});
export async function setTask(t, status) {
  if (status === 'blocked') return openForm('What’s blocking it?', { label: 'Mark blocked', fields: [{ name: 'blocked', label: 'Reason', type: 'text', required: true, focus: true, hint: 'The project owner gets told' }], submit: v => patch('/api/tasks/' + t.id, { status, ...v }) });
  try { await patch('/api/tasks/' + t.id, { status }); if (status === 'done') toast(`Done: ${t.title}`); } catch (e) { oops(e); }
}
export async function kitUse(k) {
  const r = await openForm(`Take ${k.name}`, {
    label: 'Take the kits', initial: { times: 1 }, top: html`<p class="lead-in">${k.makes === null ? 'Link its parts to stock to see how many you can make.' : `Parts for ${plural(k.makes, 'kit')} in stock.`} Reusable parts are logged as a loan for the day.</p>`,
    fields: [{ name: 'times', label: 'How many kits', type: 'number', required: true, min: 1 }, { name: 'note', label: 'For', type: 'text', placeholder: 'Class or session' }], submit: v => post(`/api/kits/${k.id}/use`, v),
  });
  if (r?.batch) toast(`${plural(r.taken, 'part')} logged${r.unlinked.length ? `. ${r.unlinked.length} not linked to stock` : ''}`, { undo: r.batch });
}
export const reqForm = (lines = [], start = {}) => openForm(start.id ? 'Edit request' : 'New purchase request', {
  label: start.id ? 'Save' : 'Save draft', initial: { title: start.title || 'Lab supplies', needed: start.needed, project_id: start.project_id, program_id: start.program_id, note: start.note, lines: lines.length ? lines.map(l => ({ item_id: l.item_id, label: l.label || l.name, qty: l.qty ?? l.buy, cost: l.cost, vendor: l.vendor || '' })) : [{ item_id: null, label: '', qty: 1, cost: null, vendor: '' }] },
  fields: [{ name: 'title', label: 'Title', type: 'text', required: true, half: true }, { name: 'needed', label: 'Needed by', type: 'date', half: true }, { name: 'project_id', label: 'Project', type: 'project', half: true }, { name: 'program_id', label: 'Or a program', type: 'program', half: true }, linesField('lines', true), { name: 'note', label: 'Note for the approver', type: 'long' }],
  submit: v => start.id ? patch('/api/reqs/' + start.id, v) : post('/api/reqs', v).then(r => { toast(`Draft ${r.code} saved`); go('/buying/' + r.id); return r; }),
}, { wide: true });
// A small editable table: pick a stock item or type a new name.
export const linesField = (name, buy, reusable) => ({ name, render: (v, set) => {
  const L = v[name] || [], up = (i, d) => set(name, L.map((x, j) => j === i ? { ...x, ...d } : x));
  return html`<div class="lines"><label>${buy ? 'What to buy' : 'What’s in one kit'}</label><div class=${'line head' + (buy ? ' buy' : '')}><span>Item</span><span>Qty</span>${buy ? html`<span>Cost each</span><span>From</span>` : html`<span>Reusable</span>`}<span></span></div>
    ${L.map((l, i) => html`<div class=${'line' + (buy ? ' buy' : '')} key=${i}><${Picker} type="item" value=${l.item_id || (l.label ? -1 : null)} text=${l.label} onChange=${(id, x) => up(i, { item_id: id, label: x?.name || '', ...(buy && x ? { cost: x.cost ?? l.cost, vendor: x.vendor || l.vendor } : {}) })} onNew=${q => up(i, { item_id: null, label: q })} />
      <input type="text" inputmode="decimal" aria-label="Quantity" value=${l.qty ?? ''} onInput=${e => up(i, { qty: e.target.value })} />${buy ? html`<input type="text" inputmode="decimal" aria-label="Cost each" value=${l.cost ?? ''} placeholder="?" onInput=${e => up(i, { cost: e.target.value })} /><input type="text" aria-label="Vendor" value=${l.vendor || ''} onInput=${e => up(i, { vendor: e.target.value })} />` : html`<input type="checkbox" aria-label="Reusable" checked=${!!l.reusable} onChange=${e => up(i, { reusable: e.target.checked ? 1 : 0 })} />`}
      <button type="button" class="x" aria-label="Remove line" onClick=${() => set(name, L.filter((_, j) => j !== i))}><${Icon} n="x" s=${15} /></button></div>`)}
    <${Btn} kind="small" icon="plus" onClick=${() => set(name, [...L, { item_id: null, label: '', qty: 1 }])}>Add a line</${Btn}></div>`;
} });
export const passwordShown = (name, username, pw) => openDialog(close => html`<div class="body"><p>Give ${name} these details in person. The password is shown once, and they choose their own when they sign in.</p><div class="creds"><span>Username</span><b>${username}</b><span>Password</span><b class="mono">${pw}</b></div></div><footer><${Btn} icon="copy" onClick=${() => copy(`Fab OS username: ${username}\npassword: ${pw}`)}>Copy</${Btn}><${Btn} kind="main" onClick=${() => close(true)}>Done</${Btn}></footer>`, { title: 'Sign-in details', sticky: true });
export const signOut = async () => { const r = await post('/api/logout', {}, { quiet: true }).catch(() => ({})); return () => { if (r.access || app.state?.access) location.href = '/cdn-cgi/access/logout'; else { location.hash = ''; location.reload(); } }; };
export const passwordForm = () => openForm('Change your password', { label: 'Change it', fields: [{ name: 'current', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' }, { name: 'password', label: 'New password', type: 'password', required: true, hint: 'At least 10 characters', autocomplete: 'new-password' }], submit: v => post('/api/me/password', v).then(() => toast('Password changed. Other devices are signed out.')) });
export const ideaForm = (v, start = {}) => openForm(v ? 'Edit idea' : 'Capture an idea', {
  initial: v || start, label: v ? 'Save' : 'Save idea', fields: [{ name: 'name', label: 'Name', type: 'text', required: true, focus: true }, { name: 'contact', label: 'Whose idea is it', type: 'text', hint: 'A named contact opens the next stage' }, { name: 'problem', label: 'What problem does it solve, and for whom', type: 'long' }, { name: 'solution', label: 'The idea', type: 'long' },
    { name: 'owner_id', label: 'Who looks after it here', type: 'user', half: true }, { name: 'program_id', label: 'Program', type: 'program', half: true }, { name: 'source', label: 'Where it came from', type: 'text' }],
  submit: (x, d) => v ? patch('/api/ventures/' + v.id, d) : post('/api/ventures', x).then(r => { go('/ventures/' + r.id); return r; }),
}, { wide: true });
export const personForm = (program, p) => openForm(p ? `Edit ${p.name}` : 'Add a person', {
  initial: p || { status: 'enrolled' }, label: p ? 'Save' : 'Add', fields: [{ name: 'name', label: 'Name', type: 'text', required: true, focus: true, half: true }, { name: 'grp', label: 'Class or group', type: 'text', half: true },
    ...(p ? [{ name: 'program_id', label: 'Program', type: 'program' }] : []), { name: 'status', label: 'Status', type: 'choice', options: [['enquiry', 'Enquiry'], ['enrolled', 'Enrolled'], ['active', 'Active'], ['completed', 'Completed'], ['dropped', 'Left']] }, { name: 'goal', label: 'What they want to learn or build', type: 'long' }, { name: 'mentor_id', label: 'Mentor', type: 'user', half: true }, { name: 'project_id', label: 'Project', type: 'project', half: true },
    { name: 'contact', label: 'Contact', type: 'text', hint: 'Only admins and their mentor can see this. For children, record a parent’s or school’s contact.' }],
  extra: (v, s) => html`<${Match} program=${program} goal=${v.goal} pick=${id => s('mentor_id', id)} now=${v.mentor_id} />`,
  submit: (x, d) => p ? patch('/api/people/' + p.id, d) : post(`/api/programs/${program}/people`, x).then(() => toast(`${x.name} added`)),
}, { wide: true });
function Match({ program, goal, pick, now }) {
  const [r, set] = useState([]);
  useEffect(() => { if (!goal || goal.length < 4) return set([]); const t = setTimeout(() => get(`/api/programs/${program}/match?goal=${encodeURIComponent(goal.slice(0, 200))}`).then(x => set(x.filter(m => m.match.length).slice(0, 3))).catch(() => {}), 400); return () => clearTimeout(t); }, [goal]);
  return r.length ? html`<div class="match"><small>Good mentor matches</small>${r.map(m => html`<button type="button" class=${now === m.id ? 'on' : ''} onClick=${() => pick(m.id)}><b>${m.name}</b> knows ${m.match.join(', ')} · ${plural(m.load, 'learner')}</button>`)}</div>` : null;
}
export const meetForm = (program, m) => openForm(m ? 'Edit session' : 'Plan a session', {
  initial: m || { start: `${today()}T16:00`, minutes: 60, repeat: 1, trainer_id: me().id, kit_times: 1 }, label: m ? 'Save' : 'Plan it',
  fields: [{ name: 'title', label: 'Title', type: 'text', required: true, focus: true }, { name: 'start', label: 'Starts', type: 'datetime', required: true, half: true }, { name: 'minutes', label: 'Minutes', type: 'number', half: true }, { name: 'trainer_id', label: 'Run by', type: 'user', half: true }, { name: 'place', label: 'Where', type: 'text', half: true },
    { name: 'kit_id', label: 'Kit needed', type: 'kit', half: true }, { name: 'kit_times', label: 'How many kits', type: 'number', half: true, show: v => v.kit_id }, ...(m ? [{ name: 'status', label: 'Status', type: 'choice', options: [['planned', 'Planned'], ['done', 'Done'], ['cancelled', 'Cancelled']] }] : [{ name: 'repeat', label: 'Repeat for how many weeks', type: 'number', hint: '1 means just once' }]), { name: 'plan', label: 'Plan', type: 'long' }],
  submit: (v, d) => m ? patch('/api/meets/' + m.id, d) : post(`/api/programs/${program}/meets`, v).then(r => toast(r.count > 1 ? `${r.count} sessions planned` : 'Session planned')),
  danger: m && html`<${Btn} kind="quiet" onClick=${async () => { const how = await openDialog(close => html`<div class="body"><p>Delete it if it was planned by mistake. If it was called off, set it to Cancelled instead, so people see that.</p></div><footer><${Btn} onClick=${() => close()}>Keep it</${Btn}>${m.status === 'planned' && html`<${Btn} onClick=${() => close('later')}>This and later ones</${Btn}>`}<${Btn} kind="danger" onClick=${() => close('one')}>Just this one</${Btn}></footer>`, { title: 'Delete this session?' }); if (how) del('/api/meets/' + m.id + (how === 'later' ? '?later=1' : '')).then(r => { toast(r.count > 1 ? `${r.count} sessions deleted` : 'Deleted'); closeDialog(); }).catch(oops); }}>Delete</${Btn}>`,
}, { wide: true });
export async function runAction(a) {       // buttons that come with a readiness check
  if (a.type === 'request') return reqForm(a.lines, { project_id: a.project_id, title: 'Parts for a project' });
  if (a.type === 'reserve') { try { const r = await post(`/api/projects/${a.project_id}/reserve`); toast(`Set aside ${plural(r.held, 'part')}`); } catch (e) { oops(e); } }
}
