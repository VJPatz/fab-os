// Running programs: health with reasons, goals, phases, risks and decisions, partners, money, updates, the portfolio and the impact report.
import * as db from './db.js';
import { ApiError, api, bad, can } from './core.js';
import { Day, Stamp, DAY, round, span } from './util.js';
import { meet_rows, people_rows, project_rows, task_rows } from './work.js';

const s = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const gap = (a, b) => Math.floor((Day.parse(b) - Day.parse(a)) / DAY);
const shift = (d, n) => Day.parse(d).plus(span.days(n)).iso();
/** Admins, and whoever runs the program, may change its plan, goals, money and partners. */
export const runs = (c, g) => can(c.user, 'program.edit') || (can(c.user, 'program.run') && g.owner_id === c.user.id);
function mine(c, id) {
  const g = c.get('programs', id, 'program');
  if (!runs(c, g)) throw new ApiError(403, 'Only an admin or the person running this program can change that.');
  return g;
}
const pick = (c, spec, partial) => Object.fromEntries(Object.entries(spec).filter(([k]) => !partial || k in c.body).map(([k, f]) => [k, f(c)]));

// ---------------------------------------------------------------------- goals
/** Goals that count themselves from the records. 'manual' is typed in. */
export const SOURCES = {
  joined: ['People enrolled', 'people'], completed: ['People who finished', 'people'], attendance: ['Average attendance', '%'], sessions: ['Sessions held', 'sessions'],
  hours: ['Learner hours', 'hours'], projects: ['Projects finished', 'projects'], partners: ['Active partners', 'partners'], manual: ['Something else', ''],
};
function counts(c, id) {
  const p = c.one("SELECT SUM(status IN('enrolled','active','completed')) AS joined, SUM(status='completed') AS completed, SUM(status IN('enrolled','active')) AS active, SUM(status='enquiry') AS enquiries, SUM(status='dropped') AS dropped, COUNT(*) AS total FROM people WHERE program_id=?", id);
  const m = c.one("SELECT COUNT(DISTINCT m.id) AS sessions, SUM(a.present) AS came, COUNT(a.person_id) AS marked, SUM(a.present*m.minutes) AS mins FROM meets m LEFT JOIN attendance a ON a.meet_id=m.id WHERE m.program_id=? AND m.status='done'", id);
  return { joined: p.joined || 0, completed: p.completed || 0, active: p.active || 0, enquiries: p.enquiries || 0, dropped: p.dropped || 0, total: p.total, sessions: m.sessions, marked: m.marked, came: m.came || 0, attendance: m.marked ? Math.round((100 * m.came) / m.marked) : null, hours: Math.round((m.mins || 0) / 60),
    projects: c.val("SELECT COUNT(*) FROM projects WHERE program_id=? AND status='done'", id), partners: c.val("SELECT COUNT(*) FROM partners WHERE program_id=? AND status='active'", id) };
}
/** How far through its dates a program is, 0 to 1. */
export function elapsed(g) {
  if (!g.start || !g.end || g.end <= g.start) return null;
  return Math.min(1, Math.max(0, gap(g.start, db.today()) / gap(g.start, g.end)));
}
function goal_rows(c, g, n) {
  const at = elapsed(g);
  return c.all('SELECT * FROM goals WHERE program_id=? ORDER BY id', g.id).map(x => {
    const now = x.source === 'manual' ? x.actual : n[x.source] ?? 0, part = now / x.target, level = x.source === 'attendance';
    const started = level ? n.marked > 0 : at !== null && at > 0.15;
    const state = level && !started ? 'early' : part >= 1 ? 'met' : g.status === 'closed' ? 'missed' : !started ? 'early' : part < (level ? 0.9 : at - 0.2) ? 'behind' : 'on';
    return { ...x, now, unit: x.source === 'manual' ? x.unit : SOURCES[x.source][1], state, expected: level || at === null ? null : round(x.target * at, 1) };
  });
}
const GOAL = {
  title: c => c.text('title', 'Goal', { max: 120 }), source: c => c.pick('source', Object.keys(SOURCES), 'manual', 'way to measure it'),
  target: c => { const v = c.num('target', 'Target', { required: true, min: 0 }); if (!v) bad('Target must be more than zero.', { field: 'target' }); return v; },
  actual: c => c.num('actual', 'So far', { min: 0, default: 0 }), unit: c => c.text('unit', 'Unit', { max: 20 }),
};
export function goal_add(c, id) {
  const g = mine(c, id), d = pick(c, GOAL);
  d.title ||= d.source === 'manual' ? bad('Name the goal.', { field: 'title' }) : SOURCES[d.source][0];
  if (d.source === 'attendance' && d.target > 100) bad('Attendance can’t go above 100%.', { field: 'target' });
  const gid = c.insert('goals', { program_id: id, ...d, updated: db.now() });
  c.log('created', 'program', id, `${g.name}: goal “${d.title}”, target ${d.target}`);
  return { id: gid };
}
api('POST', '/api/programs/{id}/goals', 'program.run', goal_add);
/** Change one line that belongs to a program, or remove it. */
function line(table, label, spec, tidy = d => d) {
  return (c, id) => {
    const x = c.get(table, id, label), g = mine(c, x.program_id);
    if (c.flag('remove')) c.run(`DELETE FROM ${table} WHERE id=?`, id);
    else c.update(table, id, tidy(pick(c, spec, true), x, c));
    c.log('changed', 'program', g.id, `${g.name}: ${c.flag('remove') ? 'removed' : 'edited'} ${label} “${x.title || x.name}”`);
    return { ok: true };
  };
}
api('PATCH', '/api/goals/{id}', 'program.run', line('goals', 'goal', GOAL, (d, x) => {
  if ('title' in d && !d.title) d.title = x.title;
  if ((d.source || x.source) === 'attendance' && (d.target || x.target) > 100) bad('Attendance can’t go above 100%.', { field: 'target' });
  return { ...d, updated: db.now() };
}));

// --------------------------------------------------------------------- phases
const PHASE = { title: c => c.text('title', 'Phase', { required: true, max: 120 }), start: c => c.date('start', 'Start', true), due: c => c.date('due', 'End', true) };
const order = d => { if (d.due < d.start) bad('The end is before the start.', { field: 'due' }); return d; };
export function phase_add(c, id) {
  const g = mine(c, id), d = order(pick(c, PHASE)), pid = c.insert('phases', { program_id: id, ...d });
  c.log('created', 'program', id, `${g.name}: phase “${d.title}”`);
  return { id: pid };
}
api('POST', '/api/programs/{id}/phases', 'program.run', phase_add);
api('PATCH', '/api/phases/{id}', 'program.run', line('phases', 'phase', { ...PHASE, done: c => c.flag('done') }, (d, x) => {
  order({ start: d.start || x.start, due: d.due || x.due });
  if ('done' in d) { d.done_at = d.done ? db.now() : null; delete d.done; }
  return d;
}));
function phase_rows(c, id) {
  const t = db.today();
  return c.all('SELECT * FROM phases WHERE program_id=? ORDER BY start, due, id', id).map(p => ({ ...p, state: p.done_at ? 'done' : p.due < t ? 'late' : p.start <= t ? 'now' : 'next', late: !p.done_at && p.due < t ? gap(p.due, t) : 0 }));
}

// ---------------------------------------------------- risks, issues, decisions
const KINDS = ['risk', 'issue', 'decision'];
const RISK = {
  kind: c => c.pick('kind', KINDS, 'risk'), title: c => c.text('title', 'What is it', { required: true, max: 200 }), detail: c => c.text('detail', undefined, { max: 2000 }),
  level: c => c.pick('level', ['low', 'medium', 'high'], 'medium'), owner_id: c => c.ref('owner_id', 'users', 'person'), due: c => c.date('due'),
};
export function risk_rows(c, where = '', ...a) {
  const t = db.today();
  return c.all(`SELECT r.*, u.name AS owner, g.name AS program, g.owner_id AS runner, b.name AS closer FROM risks r JOIN programs g ON g.id=r.program_id LEFT JOIN users u ON u.id=r.owner_id LEFT JOIN users b ON b.id=r.closed_by ${where}
    ORDER BY r.closed_at IS NOT NULL, r.closed_at DESC, CASE r.level WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, COALESCE(r.due,'9999'), r.id`, ...a)
    .map(r => ({ ...r, late: !r.closed_at && !!r.due && r.due < t, editable: runs(c, { owner_id: r.runner }) || r.owner_id === c.user.id || r.by_id === c.user.id }));
}
export function risk_add(c, id) {
  const g = c.get('programs', id, 'program'), d = pick(c, RISK);
  d.owner_id ||= g.owner_id;
  const rid = c.insert('risks', { program_id: id, ...d, by_id: c.user.id, created: db.now() });
  c.log('created', 'program', id, `${g.name}: ${d.kind} “${d.title}”`);
  c.notify([d.owner_id], d.kind === 'decision' ? `Decision needed: ${d.title}` : `${d.level === 'high' ? 'High ' : 'New '}${d.kind}: ${d.title}`, `/programs/${id}/risks`);
  return { id: rid };
}
api('POST', '/api/programs/{id}/risks', 'program.run', risk_add);
api('PATCH', '/api/risks/{id}', 'program.run', (c, id) => {
  const r = risk_rows(c, 'WHERE r.id=?', id)[0];
  if (!r) throw new ApiError(404, 'That entry no longer exists.');
  if (!r.editable) throw new ApiError(403, 'Only its owner, an admin or the person running this program can change that.');
  if (c.flag('remove')) { mine(c, r.program_id); c.run('DELETE FROM risks WHERE id=?', id); c.log('removed', 'program', r.program_id, `${r.program}: removed ${r.kind} “${r.title}”`); return { ok: true }; }
  const d = pick(c, RISK, true);
  if ('close' in c.body) {
    const on = c.flag('close');
    // decisions change a program's course, so they stay with its runner and the admins
    if (on && r.kind === 'decision' && !runs(c, { owner_id: r.runner })) throw new ApiError(403, 'An admin or the person running this program makes this decision.');
    d.outcome = on ? c.text('outcome', r.kind === 'decision' ? 'What was decided' : 'How it ended', { required: r.kind === 'decision', max: 2000 }) : '';
    [d.closed_at, d.closed_by] = on ? [db.now(), c.user.id] : [null, null];
    if (on && r.kind === 'decision') c.notify([r.by_id, r.owner_id], `Decided: ${r.title}`, `/programs/${r.program_id}/risks`);
  }
  c.update('risks', id, d);
  if (d.owner_id && d.owner_id !== r.owner_id) c.notify([d.owner_id], `Yours to handle: ${r.title}`, `/programs/${r.program_id}/risks`);
  c.log('changed', 'program', r.program_id, `${r.program}: ${'close' in c.body ? (c.flag('close') ? (r.kind === 'decision' ? 'decided' : 'closed') : 'reopened') : 'edited'} ${r.kind} “${r.title}”`);
  return { ok: true };
});
api('GET', '/api/risks', 'report', c => risk_rows(c, "WHERE g.status<>'closed' AND (r.closed_at IS NULL OR r.closed_at>=?)", Stamp.now().plus(-span.days(60)).iso()));

// ------------------------------------------------------------------- partners
export const PKINDS = ['school', 'college', 'company', 'ngo', 'funder', 'government', 'other'];
const PARTNER = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }), kind: c => c.pick('kind', PKINDS, 'other'), status: c => c.pick('status', ['talking', 'agreed', 'active', 'ended'], 'talking'),
  gives: c => c.text('gives', undefined, { max: 500 }), contact: c => c.text('contact', undefined, { max: 200 }),
};
export function partner_add(c, id) {
  const g = mine(c, id), d = pick(c, PARTNER), pid = c.insert('partners', { program_id: id, ...d, created: db.now() });
  c.log('created', 'program', id, `${g.name}: partner ${d.name}`);
  return { id: pid };
}
api('POST', '/api/programs/{id}/partners', 'program.run', partner_add);
api('PATCH', '/api/partners/{id}', 'program.run', line('partners', 'partner', PARTNER));
api('GET', '/api/partners', 'report', c => c.all("SELECT p.*, g.name AS program FROM partners p JOIN programs g ON g.id=p.program_id ORDER BY p.status='ended', p.name COLLATE NOCASE"));

// ---------------------------------------------------------------------- money
const SPEND = { title: c => c.text('title', 'What for', { required: true, max: 160 }), amount: c => c.qty('amount', 'Amount'), day: c => c.date('day') || db.today() };
export function spend_add(c, id) {
  const g = mine(c, id), d = pick(c, SPEND), sid = c.insert('spends', { program_id: id, ...d, by_id: c.user.id });
  c.log('created', 'program', id, `${g.name}: spent ${d.amount} on ${d.title}`);
  return { id: sid };
}
api('POST', '/api/programs/{id}/spends', 'program.run', spend_add);
api('PATCH', '/api/spends/{id}', 'program.run', line('spends', 'expense', SPEND));
const BUYS = "FROM reqs r JOIN req_lines l ON l.req_id=r.id LEFT JOIN projects p ON p.id=r.project_id WHERE (r.program_id=? OR (r.program_id IS NULL AND p.program_id=?)) AND r.status IN('approved','ordered','received')";
/** Typed-in expenses plus approved purchase requests, so buying parts counts without typing it twice. */
function money(c, g) {
  const typed = c.val('SELECT SUM(amount) FROM spends WHERE program_id=?', g.id) || 0, bought = c.val(`SELECT SUM(l.qty*COALESCE(l.cost,0)) ${BUYS}`, g.id, g.id) || 0, spent = round(typed + bought, 2);
  return { budget: g.budget, typed: round(typed, 2), bought: round(bought, 2), spent, left: g.budget === null ? null : round(g.budget - spent, 2), part: g.budget ? spent / g.budget : null };
}

// -------------------------------------------------------------------- updates
export function update_add(c, id) {
  const g = mine(c, id), d = { call: c.pick('call', ['good', 'watch', 'risk'], 'good', 'status'), done: c.text('done', 'What moved', { required: true, max: 2000 }), next: c.text('next', undefined, { max: 2000 }), win: c.text('win', undefined, { max: 500 }) };
  const uid = c.insert('updates', { program_id: id, ts: db.now(), ...d, user_id: c.user.id });
  c.log('update', 'program', id, `${g.name}: posted an update`);
  if (d.call !== 'good') c.notify(c.all("SELECT id FROM users WHERE role='lead' AND active=1").map(u => u.id), `${g.name}: ${d.call === 'risk' ? 'at risk' : 'needs watching'}, says ${c.user.name.split(' ')[0]}`, `/programs/${id}`);
  return { id: uid };
}
api('POST', '/api/programs/{id}/updates', 'program.run', update_add);
const update_rows = (c, id, limit) => c.all('SELECT x.*, u.name AS who FROM updates x LEFT JOIN users u ON u.id=x.user_id WHERE x.program_id=? ORDER BY x.id DESC LIMIT ?', id, limit);

// --------------------------------------------------------------------- health
/** A score with its reasons. Every reason names the tab that fixes it, so nobody has to guess why something is red. */
export function program_health(c, g, x) {
  if (g.status !== 'active') return { state: g.status, score: null, why: [] };
  const t = db.today(), why = [];
  let score = 100;
  const hit = (points, text, tab = '') => { score -= points; why.push({ text, tab, points }); };
  const late = x.phases.filter(p => p.late);
  if (late.length) hit(Math.min(35, 15 * late.length + (late[0].late > 14 ? 10 : 0)), late.length === 1 ? `“${late[0].title}” is ${s(late[0].late, 'day')} late` : `${late.length} phases late`, 'plan');
  if (g.end && g.end < t) hit(25, `Past its end date by ${s(gap(g.end, t), 'day')}`, 'plan');
  for (const o of x.goals.filter(o => o.state === 'behind').slice(0, 3)) hit(10, `${o.title}: ${o.now} of ${o.target}${o.unit === '%' ? '%' : ''}, behind pace`, 'impact');
  const w = c.one("SELECT SUM(t.due<?) AS late, SUM(t.status='blocked') AS blocked FROM tasks t LEFT JOIN projects p ON p.id=t.project_id WHERE (t.program_id=? OR p.program_id=?) AND t.status<>'done' AND COALESCE(p.status,'active')='active'", t, g.id, g.id);
  if (w.late) hit(Math.min(20, 5 * w.late), `${s(w.late, 'task')} overdue`, 'plan');
  if (w.blocked) hit(Math.min(16, 8 * w.blocked), `${s(w.blocked, 'task')} blocked`, 'plan');
  const open = x.risks.filter(r => !r.closed_at), bad_ = open.filter(r => r.level === 'high' && r.kind !== 'decision'), waiting = open.filter(r => r.kind === 'decision' && r.late), stale = open.filter(r => r.late && r.kind !== 'decision' && r.level !== 'high');
  if (bad_.length) hit(Math.min(40, bad_.reduce((n, r) => n + (r.kind === 'issue' ? 20 : 12), 0)), bad_.length === 1 ? `High ${bad_[0].kind}: ${bad_[0].title}` : `${bad_.length} high risks or issues open`, 'risks');
  if (waiting.length) hit(Math.min(20, 10 * waiting.length), waiting.length === 1 ? `Decision overdue: ${waiting[0].title}` : `${waiting.length} decisions overdue`, 'risks');
  if (stale.length) hit(5, `${s(stale.length, 'risk')} past the review date`, 'risks');
  if (x.money.part > 1) hit(25, 'Over budget', 'impact');
  else if (x.money.part > 0.9 && (x.at === null || x.at < 0.85)) hit(12, `${Math.round(x.money.part * 100)}% of the budget is used`, 'impact');
  const recent = c.one('SELECT AVG(a.present)*100 AS pc, COUNT(*) AS n FROM attendance a WHERE a.meet_id IN (SELECT m.id FROM meets m WHERE m.program_id=? AND m.status=\'done\' ORDER BY m.start DESC LIMIT 4)', g.id);
  if (recent.n >= 8 && recent.pc < 60) hit(15, `Attendance down to ${Math.round(recent.pc)}% lately`, 'sessions');
  const missing = c.val("SELECT COUNT(*) FROM meets WHERE program_id=? AND status='planned' AND start<?", g.id, t);
  if (missing) hit(Math.min(12, 4 * missing), `Attendance missing for ${s(missing, 'session')}`, 'sessions');
  if (['mentorship', 'internship'].includes(g.kind)) {
    const alone = c.val("SELECT COUNT(*) FROM people WHERE program_id=? AND status IN('enrolled','active') AND mentor_id IS NULL", g.id);
    if (alone) hit(Math.min(15, 5 * alone), `${s(alone, 'learner')} without a mentor`, 'people');
  }
  if (x.quiet) hit(Math.min(12, 4 * x.quiet), `${s(x.quiet, 'learner')} gone quiet`, 'people');
  const sick = x.projects.filter(p => p.health.state === 'risk').length;
  if (sick) hit(Math.min(20, 10 * sick), `${s(sick, 'project')} at risk`, 'plan');
  const said = x.update && gap(x.update.ts.slice(0, 10), t) <= 14 ? x.update : null;
  if (!said && gap(g.created.slice(0, 10), t) > 14) hit(5, x.update ? `No update for ${s(gap(x.update.ts.slice(0, 10), t), 'day')}` : 'No update posted yet', '');
  if (said && said.call !== 'good') hit(0, `${said.who.split(' ')[0]} says: ${said.call === 'risk' ? 'at risk' : 'keep watching'}`, '');
  score = Math.max(0, score);
  let state = score >= 80 ? 'good' : score >= 55 ? 'watch' : 'risk';
  // the person running it can raise the alarm, but can't talk the record down
  if (said?.call === 'risk') state = 'risk';
  else if (said?.call === 'watch' && state === 'good') state = 'watch';
  why.sort((a, b) => b.points - a.points);
  return { state, score, why };
}
/** Everything the portfolio and the program page both need. */
export function look(c, g) {
  const n = counts(c, g.id), at = elapsed(g), phases = phase_rows(c, g.id), staff = can(c.user, 'report');
  const x = { at, phases, money: money(c, g), goals: goal_rows(c, g, n), risks: risk_rows(c, 'WHERE r.program_id=?', g.id), projects: project_rows(c, "WHERE p.program_id=? AND p.status<>'archived'", g.id), update: update_rows(c, g.id, 1)[0] || null,
    quiet: g.status === 'active' && n.active ? people_rows(c, "WHERE p.program_id=? AND p.status IN('enrolled','active')", g.id).filter(p => p.stalled).length : 0 };
  x.health = program_health(c, g, x);
  if (!staff) { x.money = null; x.risks = []; x.health.why = x.health.why.filter(w => !['risks', 'impact'].includes(w.tab)); }
  return { ...x, counts: n, mine: runs(c, g) };
}
/** Adds the plan, goals, risks, partners and money to what /api/programs/{id} already returns. */
export function enrich(c, g) {
  const staff = can(c.user, 'report'), x = look(c, g);
  Object.assign(g, x, { tasks: task_rows(c, "WHERE (t.program_id=? OR p.program_id=?) AND (t.status<>'done' OR t.done_at>=?)", g.id, g.id, Stamp.now().plus(-span.days(30)).iso()), updates: update_rows(c, g.id, 12),
    partners: c.all("SELECT * FROM partners WHERE program_id=? ORDER BY status='ended', id", g.id), ideas: can(c.user, 'venture.view') ? c.all("SELECT id,name,stage FROM ventures WHERE program_id=? AND stage<>'parked'", g.id) : [],
    spends: staff ? c.all('SELECT s.*, u.name AS who FROM spends s LEFT JOIN users u ON u.id=s.by_id WHERE s.program_id=? ORDER BY s.day DESC, s.id DESC', g.id) : [], buys: staff ? c.all(`SELECT r.id, r.code, r.title, r.status, SUM(l.qty*COALESCE(l.cost,0)) AS amount ${BUYS} GROUP BY r.id ORDER BY r.id DESC`, g.id, g.id) : [] });
  if (!staff) { g.budget = null; for (const p of g.partners) p.contact = ''; }
  return g;
}

// ------------------------------------------------------------------ portfolio
export function portfolio(c) {
  const t = db.today(), staff = can(c.user, 'report');
  const list = c.all(`SELECT g.*, u.name AS owner, u.color FROM programs g LEFT JOIN users u ON u.id=g.owner_id ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, g.name`).map(g => {
    const x = look(c, g), next = c.one("SELECT id,title,start FROM meets WHERE program_id=? AND status='planned' AND start>=? ORDER BY start LIMIT 1", g.id, t);
    return { id: g.id, code: g.code, name: g.name, kind: g.kind, status: g.status, owner: g.owner, owner_id: g.owner_id, color: g.color, start: g.start, end: g.end, seats: g.seats, description: g.description, at: x.at, health: x.health, counts: x.counts, goals: x.goals, phases: x.phases, money: x.money, mine: x.mine, next, last: x.update && { ts: x.update.ts, call: x.update.call, done: x.update.done, who: x.update.who }, projects: x.projects.filter(p => p.status === 'active').length };
  });
  const rank = { risk: 0, watch: 1, good: 2 };
  list.sort((a, b) => (rank[a.health.state] ?? 3) - (rank[b.health.state] ?? 3));
  const on = list.filter(g => g.status === 'active'), sum = f => on.reduce((n, g) => n + (f(g) || 0), 0);
  return { list, open: staff ? risk_rows(c, "WHERE r.closed_at IS NULL AND g.status<>'closed'") : [], week: meet_rows(c, "WHERE m.start>=? AND m.start<=? AND m.status<>'cancelled' ORDER BY m.start", t, shift(t, 7) + 'T23:59'),
    totals: { active: on.length, risk: on.filter(g => g.health.state === 'risk').length, watch: on.filter(g => g.health.state === 'watch').length, learners: sum(g => g.counts.active), hours: sum(g => g.counts.hours), finished: list.reduce((n, g) => n + g.counts.completed, 0) } };
}
api('GET', '/api/portfolio', 'view', portfolio);

// --------------------------------------------------------------------- people
api('GET', '/api/people', 'program.run', c => {
  const names = Object.fromEntries(c.all('SELECT id,name FROM programs').map(g => [g.id, g.name]));
  return { people: people_rows(c, "JOIN programs g ON g.id=p.program_id WHERE g.status<>'closed' OR p.status='completed'").map(p => ({ ...p, program: names[p.program_id] })),
    mentors: c.all("SELECT u.id, u.name, u.role, u.skills, u.color, (SELECT COUNT(*) FROM people WHERE mentor_id=u.id AND status IN('enrolled','active')) AS learners, (SELECT COUNT(*) FROM people WHERE mentor_id=u.id AND status='completed') AS finished, (SELECT COUNT(*) FROM meets WHERE trainer_id=u.id AND status='planned' AND start>=?) AS sessions, (SELECT COUNT(*) FROM tasks WHERE assignee_id=u.id AND status<>'done') AS tasks FROM users u WHERE u.active=1 ORDER BY learners DESC, u.name", db.today()) };
});

// -------------------------------------------------------------- impact report
export function impact(c) {
  let a, z;
  try { z = Day.parse(c.query.to || db.today()).iso(); a = Day.parse(c.query.from || shift(z, -89)).iso(); } catch { bad("Those dates aren't valid."); }
  if (a > z) bad('The start date is after the end date.');
  const only = /^\d{1,15}$/.test(c.query.program || '') ? Number(c.query.program) : null, P = only ? ' AND program_id=' + only : '', G = only ? ' AND g.id=' + only : '', end = z + 'T23:59:59';
  const rows = c.all(`SELECT * FROM programs g WHERE COALESCE(g.start,g.created)<=? AND (g."end" IS NULL OR g."end">=?)${G} ORDER BY g.name`, end, a).map(g => {
    const n = counts(c, g.id), m = c.one("SELECT COUNT(DISTINCT m.id) AS sessions, SUM(a.present) AS came, COUNT(a.person_id) AS marked, SUM(a.present*m.minutes) AS mins, COUNT(DISTINCT CASE WHEN a.present=1 THEN a.person_id END) AS reached FROM meets m LEFT JOIN attendance a ON a.meet_id=m.id WHERE m.program_id=? AND m.status='done' AND m.start BETWEEN ? AND ?", g.id, a, end);
    return { id: g.id, name: g.name, kind: g.kind, status: g.status, sessions: m.sessions, reached: m.reached, marked: m.marked, came: m.came || 0, attendance: m.marked ? Math.round((100 * m.came) / m.marked) : null, hours: Math.round((m.mins || 0) / 60), completed: n.completed, enrolled: n.joined, left: n.dropped, goals: goal_rows(c, g, n), money: money(c, g) };
  });
  const sum = k => rows.reduce((t, r) => t + (r[k] || 0), 0), ids = rows.map(r => r.id).join(',') || '0', marked = sum('marked');
  return { from: a, to: z, programs: rows, totals: { reached: sum('reached'), sessions: sum('sessions'), hours: sum('hours'), completed: sum('completed'), enrolled: sum('enrolled'), attendance: marked ? Math.round((100 * sum('came')) / marked) : null, spent: round(rows.reduce((t, r) => t + r.money.spent, 0), 2), joined: c.val(`SELECT COUNT(*) FROM people WHERE joined BETWEEN ? AND ?${P}`, a, z) },
    groups: c.all(`SELECT CASE WHEN grp='' THEN 'Not recorded' ELSE grp END AS name, COUNT(*) AS n FROM people WHERE program_id IN(${ids}) AND status IN('enrolled','active','completed') GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
    months: c.all(`SELECT SUBSTR(m.start,1,7) AS month, SUM(a.present) AS came FROM meets m JOIN attendance a ON a.meet_id=m.id WHERE m.program_id IN(${ids}) AND m.status='done' AND m.start BETWEEN ? AND ? GROUP BY 1 ORDER BY 1`, a, end),
    wins: c.all(`SELECT x.win, x.ts, g.name AS program FROM updates x JOIN programs g ON g.id=x.program_id WHERE x.win<>'' AND x.program_id IN(${ids}) AND x.ts BETWEEN ? AND ? ORDER BY x.id DESC LIMIT 20`, a, end),
    partners: c.all(`SELECT DISTINCT p.name, p.kind, p.gives, g.name AS program FROM partners p JOIN programs g ON g.id=p.program_id WHERE p.status IN('active','agreed') AND p.program_id IN(${ids}) ORDER BY p.name`),
    built: c.all(`SELECT p.id, p.name, p.outcome, g.name AS program FROM projects p JOIN programs g ON g.id=p.program_id WHERE p.status='done' AND p.program_id IN(${ids}) ORDER BY p.name`) };
}
api('GET', '/api/impact', 'report', impact);

// ------------------------------------------------------- templates and copying
// phases: title, first week, last week. tasks: title, day it's due.
export const TEMPLATES = {
  mentorship: { name: 'Mentorship cohort', kind: 'mentorship', weeks: 12, seats: 20, about: 'Learners pick a problem, get a mentor and build something real',
    phases: [['Reach out and enrol', 1, 2], ['Learn the basics', 3, 5], ['Build with a mentor', 6, 10], ['Showcase and close', 11, 12]],
    goals: [['joined', 20], ['attendance', 75], ['completed', 14], ['projects', 6]],
    tasks: [['Write the call for learners', 3], ['Confirm mentors and their hours', 7], ['Match every learner to a mentor', 14], ['Mid-point check with each learner', 42], ['Book the showcase', 60], ['Collect feedback and write the impact report', 84]],
    risks: [['risk', 'Learners drop off after the first month', 'medium'], ['risk', 'Not enough mentors for the number of learners', 'medium']] },
  school: { name: 'School program', kind: 'stem', weeks: 10, seats: 60, about: 'Regular sessions with a school, with kits and a final show',
    phases: [['Agree dates with the school', 1, 2], ['Pilot session', 3, 3], ['Run the sessions', 4, 9], ['Student show and review', 10, 10]],
    goals: [['joined', 60], ['sessions', 8], ['attendance', 85], ['hours', 700]],
    tasks: [['Get the agreement signed', 7], ['Collect parent consent through the school', 14], ['Check there are enough kits', 16], ['Fix what the pilot showed', 24], ['Invite parents to the show', 60]],
    risks: [['risk', 'School exams or holidays move the dates', 'high'], ['risk', 'Kits run short for a full class', 'medium']] },
  workshop: { name: 'Workshop', kind: 'workshop', weeks: 4, seats: 20, about: 'A one-off or short series, from idea to follow-up',
    phases: [['Plan and publish', 1, 2], ['Run it', 3, 3], ['Follow up', 4, 4]], goals: [['joined', 20], ['attendance', 80]],
    tasks: [['Set the outline and trainer', 4], ['Open registrations', 7], ['Prepare material and safety notes', 15], ['Send a feedback form', 22]], risks: [['risk', 'Too few people register', 'medium']] },
  internship: { name: 'Internship', kind: 'internship', weeks: 12, seats: 6, about: 'Interns with a supervisor, a project and a clear finish',
    phases: [['Select', 1, 2], ['Onboard and train', 3, 4], ['Project work', 5, 11], ['Hand over and review', 12, 12]], goals: [['joined', 6], ['completed', 5], ['projects', 5]],
    tasks: [['Publish the role', 3], ['Interview and choose', 12], ['Safety induction for everyone', 18], ['Mid-term review', 45], ['Write handover notes', 80]], risks: [['risk', 'Interns leave early for exams or jobs', 'medium']] },
  pilot: { name: 'Partner pilot', kind: 'other', weeks: 8, seats: null, about: 'Try an idea with one partner, then decide whether to grow it',
    phases: [['Agree what success looks like', 1, 1], ['Set up', 2, 3], ['Run the pilot', 4, 7], ['Decide: grow, change or stop', 8, 8]], goals: [['joined', 30], ['sessions', 6], ['partners', 1]],
    tasks: [['Write a one-page plan with the partner', 5], ['Agree who pays for what', 7], ['Mid-pilot review with the partner', 35], ['Write up what was learned', 52]], risks: [['decision', 'Grow, change or stop after the pilot', 'medium'], ['risk', 'The partner’s contact person changes', 'medium']] },
};
api('GET', '/api/program-templates', 'view', () => Object.entries(TEMPLATES).map(([key, t]) => ({ key, name: t.name, kind: t.kind, weeks: t.weeks, seats: t.seats, about: t.about, phases: t.phases.map(p => p[0]), goals: t.goals.length, tasks: t.tasks.length })));
/** Fill a new program from a template: dates slide from its start. */
export function from_template(c, id, key, start) {
  const t = TEMPLATES[key], last = { risk: 14, decision: t.weeks * 7 };
  for (const [title, a, z] of t.phases) c.insert('phases', { program_id: id, title, start: shift(start, 7 * (a - 1)), due: shift(start, 7 * z - 1) });
  for (const [source, target] of t.goals) c.insert('goals', { program_id: id, title: SOURCES[source][0], source, target, unit: '', updated: db.now() });
  for (const [title, d] of t.tasks) c.insert('tasks', { program_id: id, title, due: shift(start, d), by_id: c.user.id, assignee_id: c.val('SELECT owner_id FROM programs WHERE id=?', id), created: db.now() });
  for (const [kind, title, level] of t.risks) c.insert('risks', { program_id: id, kind, title, level, owner_id: c.val('SELECT owner_id FROM programs WHERE id=?', id), due: shift(start, last[kind]), by_id: c.user.id, created: db.now() });
}
/** Run it again: the plan, goals, open questions and partners move over. People, money and history stay behind. */
export function from_program(c, id, src, start) {
  const old = c.get('programs', src, 'program'), first = old.start || c.val('SELECT MIN(start) FROM phases WHERE program_id=?', src) || old.created.slice(0, 10), by = gap(first, start), owner = c.val('SELECT owner_id FROM programs WHERE id=?', id), mv = d => (d ? shift(d, by) : null);
  for (const p of c.all('SELECT * FROM phases WHERE program_id=? ORDER BY start', src)) c.insert('phases', { program_id: id, title: p.title, start: mv(p.start), due: mv(p.due) });
  for (const o of c.all('SELECT * FROM goals WHERE program_id=? ORDER BY id', src)) c.insert('goals', { program_id: id, title: o.title, source: o.source, target: o.target, unit: o.unit, updated: db.now() });
  for (const t of c.all('SELECT * FROM tasks WHERE program_id=? ORDER BY id', src)) c.insert('tasks', { program_id: id, title: t.title, detail: t.detail, priority: t.priority, due: mv(t.due), assignee_id: owner, by_id: c.user.id, created: db.now() });
  for (const r of c.all("SELECT * FROM risks WHERE program_id=? AND kind='risk' ORDER BY id", src)) c.insert('risks', { program_id: id, kind: 'risk', title: r.title, detail: r.outcome ? `Last time: ${r.outcome}` : r.detail, level: r.level, owner_id: owner, due: shift(start, 14), by_id: c.user.id, created: db.now() });
  for (const p of c.all("SELECT * FROM partners WHERE program_id=? AND status IN('active','agreed') ORDER BY id", src)) c.insert('partners', { program_id: id, name: p.name, kind: p.kind, status: 'talking', gives: p.gives, contact: p.contact, created: db.now() });
}
