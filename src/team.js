// Sign-in, people, settings, notices, activity, downloads.
import * as db from './db.js';
import { ApiError, PERMS, api, bad, can, check_pw, check_strength, fmt, hash_pw } from './core.js';
import { below, has, int, isDigits, len, list, matchStart, str, token, yes } from './util.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { encode } from 'uqr';
import { version } from '../package.json';
import { collect } from './stock.js';
import { check_entity } from './library.js';
import { getBlob, makeBackup, restore } from './backup.js';

export function rev(c) {
  return c.val('SELECT COALESCE(MAX(id),0) FROM audit');
}

export function unread(c) {
  return c.val('SELECT COUNT(*) FROM notices WHERE user_id=? AND read=0', c.user.id);
}

export function pulse(c) {
  return { rev: rev(c), unread: unread(c) };
}
api('GET', '/api/pulse', 'view', pulse);

export const USERNAME = /^[a-z0-9][a-z0-9._-]{1,29}$/;

export function clean_username(c) {
  const u = c.text('username', 'Username', { required: true, max: 30 }).toLowerCase();
  if (!matchStart(USERNAME, u)) {
    bad('Usernames use 2 to 30 small letters, numbers, dots or dashes.', { field: 'username' });
  }
  return u;
}

/** Useful defaults on day one. All editable. */
export function starter(c) {
  for (const [title, cad, steps] of [
    [
      'Opening the lab',
      'daily',
      [
        'Lights, fans and exhaust on',
        'First aid kit and fire extinguishers in place',
        'Walkways and exits clear',
        'Machines look normal, no warning lights',
        "Check today's sessions and bookings",
      ],
    ],
    [
      'Closing the lab',
      'daily',
      [
        'Soldering irons off and cool',
        'Lithium batteries off charge and stored',
        '3D printers finished or safe to leave',
        'Laser and power tools switched off at the wall',
        'Tools back in their places',
        'Benches cleared, bins emptied',
        'Windows shut, lights off, door locked',
      ],
    ],
    [
      'Weekly care',
      'weekly',
      [
        'Count one storage area',
        'Check overdue loans',
        'Look over open fault reports',
        'Wipe down machines and vacuum',
        'Check chemicals and battery storage',
      ],
    ],
  ]) {
    c.insert('checklists', { title, cadence: cad, steps: JSON.stringify(steps) });
  }
  for (const [title, kind, must, body] of list(STARTER_PAGES)) {
    c.insert('articles', { title, kind, must_read: must, body, created: db.now(), updated: db.now() });
  }
}

export const STARTER_PAGES = [
  [
    'Lab ground rules',
    'safety',
    1,
    `A starting point. Edit it to match your lab's own rules.

## Before you start
- Closed shoes, hair tied back, no loose sleeves near machines
- Safety glasses for cutting, drilling, soldering and sanding
- Only use machines you've been inducted on

## While you work
- Never leave a laser cutter or a hot tool unattended
- Solder and paint with the extractor running
- If something looks or smells wrong, stop, switch it off and report it

## When you finish
- Put tools back and log what you used
- Clean the bench for the next person

## In an emergency
1. Get people away from danger
2. Cut the power if it is safe to do so
3. Call your building's emergency contact
4. Tell the lab lead`,
  ],
  [
    'Storing and charging lithium batteries',
    'safety',
    1,
    `General guidance. Follow the battery maker's instructions first.

- Charge only with a charger made for that battery type
- Stay in the room while charging
- Charge on a surface that doesn't burn, away from paper and wood
- Don't use a battery that is swollen, dented, punctured or hot
- Store away from metal parts that could bridge the terminals
- Report a damaged battery as a **safety** fault and keep it away from others`,
  ],
  [
    'How to write a good fault report',
    'guide',
    0,
    `A good report saves the next person an hour.

1. **What happened**, in one line: *Nozzle clogs after 10 minutes*
2. **What you were doing**: material, settings, file
3. **What you already tried**
4. Add a photo

Choose **Stops work** if the machine can't be used, and **Safety** if someone could get hurt. Both take the machine out of service straight away.`,
  ],
];

export function me_edit(c) {
  c.update(
    'users',
    c.user.id,
    collect(
      c,
      { skills: c => c.text('skills', undefined, { max: 300 }), color: c => c.num('color', undefined, { min: 0, max: 7, whole: true }) },
      true,
    ),
  );
  return { ok: true };
}
api('PATCH', '/api/me', 'view', me_edit);

// ---------------------------------------------------------------------- users
export function users(c) {
  const out =
    c.all(`SELECT id,name,username,role,skills,color,active,must_change,created, (SELECT MAX(created) FROM sessions s WHERE s.user_id=u.id) AS last_in,
        (SELECT COUNT(*) FROM people p WHERE p.mentor_id=u.id AND p.status IN('enrolled','active')) AS mentees,
        (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id=u.id AND t.status<>'done') AS tasks,
        (SELECT COUNT(*) FROM loans l WHERE l.user_id=u.id AND l.closed_at IS NULL) AS loans FROM users u ORDER BY u.active DESC, CASE role WHEN 'lead' THEN 0 WHEN 'admin' THEN 1 WHEN 'trainer' THEN 2 ELSE 3 END, name`);
  for (const u of list(out)) {
    u.machines = c
      .all("SELECT m.name FROM inductions n JOIN machines m ON m.id=n.machine_id WHERE n.user_id=? AND m.status<>'retired'", u.id)
      .map(r => r.name);
    if (!can(c.user, 'users')) {
      delete u['last_in'];
      delete u['must_change'];
    }
  }
  return out;
}
api('GET', '/api/users', 'view', users);

/** Admins run trainers and interns. Only a lead creates or changes admins and leads. */
export function guard_role(c, role, target = null) {
  if (c.user.role !== 'lead' && (['lead', 'admin'].includes(role) || (yes(target) && ['lead', 'admin'].includes(target.role)))) {
    throw new ApiError(403, 'Only the lead can manage leads and admins.');
  }
}

export function temp_password() {
  const words = 'amber bolt cedar copper delta ember flint gear hinge jade kiln lathe maple nickel onyx pine quartz rivet solder teak umber valve weld zinc'.split(' ');
  return [0, 1, 2].map(() => words[below(words.length)]).join('-') + `-${below(900) + 100}`;
}

// --------------------------------------------------------- settings & notices
export function settings_edit(c) {
  const allowed = {
    lab_name: c => c.text('lab_name', 'Lab name', { required: true, max: 80 }),
    currency: c => c.text('currency', undefined, { max: 4 }) || '₹',
    loan_days: c => c.num('loan_days', 'Loan days', { required: true, min: 1, max: 365, whole: true }),
    lead_days: c => c.num('lead_days', 'Delivery days', { required: true, min: 1, max: 365, whole: true }),
    admin_limit: c => c.num('admin_limit', 'Limit', { min: 0, default: 0 }),
    voice_online: c => c.flag('voice_online'),
    label_mode: c => c.pick('label_mode', ['code', 'link']),
    open_from: c => hhmm(c, 'open_from'),
    open_to: c => hhmm(c, 'open_to'),
  };
  const data = collect(c, allowed, true);
  if ((has(data, 'admin_limit') || has(data, 'voice_online')) && c.user.role !== 'lead') {
    throw new ApiError(403, 'Only the lead can change approval limits and voice privacy.');
  }
  const s = { ...db.settings(c), ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, str(v)])) };
  if (s.open_to <= s.open_from) {
    bad('Closing time must be after opening time.', { field: 'open_to' });
  }
  for (const [k, v] of Object.entries(data)) {
    c.run('UPDATE meta SET value=? WHERE key=?', str(v), k);
  }
  c.log('changed', 'settings', 0, 'Settings: ' + Object.entries(data).map(([k, v]) => `${k} → ${v}`).join(', '));
  return db.settings(c);
}
api('PATCH', '/api/settings', 'settings', settings_edit);

export function hhmm(c, key) {
  const v = c.text(key, 'Time', { max: 5 });
  if (!matchStart(/^([01]\d|2[0-3]):[0-5]\d$/, v)) {
    bad('Use a time like 09:00.', { field: key });
  }
  return v;
}

export function notices(c) {
  return c.all('SELECT * FROM notices WHERE user_id=? ORDER BY id DESC LIMIT 60', c.user.id);
}
api('GET', '/api/notices', 'view', notices);

export function notices_read(c) {
  if (yes(c.body.id ?? null)) {
    c.run('UPDATE notices SET read=1 WHERE user_id=? AND id=?', c.user.id, c.num('id', undefined, { whole: true }));
  } else {
    c.run('UPDATE notices SET read=1 WHERE user_id=?', c.user.id);
  }
  return { unread: unread(c) };
}
api('POST', '/api/notices/read', 'view', notices_read);

export function activity(c) {
  const [q, before] = [c.query.q ?? '', (c.query.before ?? null) || '999999999999'];
  if (!isDigits(before) || len(before) > 15) {
    bad("That isn't a place in the log.");
  }
  return c.all(
    "SELECT id,ts,who,action,entity,entity_id,summary,ip FROM audit WHERE id<? AND INSTR(LOWER(who||' '||action||' '||summary),LOWER(?)) ORDER BY id DESC LIMIT 100",
    int(before),
    q,
  );
}
api('GET', '/api/activity', 'audit', activity);

export function activity_verify(c) {
  const [ok, where] = db.verify_audit(c);
  return { ok, broken_at: where, entries: c.val('SELECT COUNT(*) FROM audit') };
}
api('GET', '/api/activity/verify', 'audit', activity_verify);

export const EXPORTS = {
  programs:
    'SELECT g.code,g.name,g.kind,g.status,u.name AS run_by,g.start,g."end",g.seats,g.budget,(SELECT COUNT(*) FROM people WHERE program_id=g.id AND status IN(\'enrolled\',\'active\')) AS learners,(SELECT COUNT(*) FROM people WHERE program_id=g.id AND status=\'completed\') AS completed,(SELECT COUNT(*) FROM meets WHERE program_id=g.id AND status=\'done\') AS sessions,g.description,g.success FROM programs g LEFT JOIN users u ON u.id=g.owner_id ORDER BY g.id',
  // contacts stay out on purpose: this file gets shared
  learners:
    'SELECT p.name,g.name AS program,p.grp AS class_or_group,p.status,u.name AS mentor,j.name AS project,p.joined,(SELECT SUM(present) FROM attendance WHERE person_id=p.id) AS came,(SELECT COUNT(*) FROM attendance WHERE person_id=p.id) AS sessions FROM people p JOIN programs g ON g.id=p.program_id LEFT JOIN users u ON u.id=p.mentor_id LEFT JOIN projects j ON j.id=p.project_id ORDER BY g.name,p.name',
  sessions:
    'SELECT m.start,m.minutes,g.name AS program,m.title,u.name AS run_by,m.place,m.status,(SELECT SUM(present) FROM attendance WHERE meet_id=m.id) AS came,(SELECT COUNT(*) FROM attendance WHERE meet_id=m.id) AS listed,m.notes FROM meets m JOIN programs g ON g.id=m.program_id LEFT JOIN users u ON u.id=m.trainer_id ORDER BY m.start',
  risks:
    'SELECT g.name AS program,r.kind,r.title,r.level,u.name AS owner,r.due,r.detail,r.outcome,r.created,r.closed_at FROM risks r JOIN programs g ON g.id=r.program_id LEFT JOIN users u ON u.id=r.owner_id ORDER BY g.name,r.id',
  inventory:
    "SELECT i.code,i.name,i.kind,i.category,l.name AS place,s.bin AS drawer,s.qty,i.unit,i.min_qty AS reorder_at,i.cost,i.vendor,i.hazard,i.notes FROM items i LEFT JOIN stock s ON s.item_id=i.id LEFT JOIN locations l ON l.id=s.location_id WHERE i.status='active' ORDER BY i.category,i.name",
  movements:
    'SELECT m.ts,u.name AS person,i.code,i.name AS item,m.reason,m.delta,m.balance,l.name AS place,m.bin AS drawer,p.name AS project,m.note FROM moves m JOIN items i ON i.id=m.item_id LEFT JOIN users u ON u.id=m.user_id LEFT JOIN locations l ON l.id=m.location_id LEFT JOIN projects p ON p.id=m.project_id ORDER BY m.id DESC',
  machines:
    'SELECT m.code,m.name,m.type,m.model,m.serial,l.name AS place,m.status,m.hours,m.notes FROM machines m LEFT JOIN locations l ON l.id=m.location_id ORDER BY m.name',
  services:
    'SELECT s.ts,m.name AS machine,s.kind,p.title AS planned_task,s.note,s.cost,s.hours,u.name AS person FROM services s JOIN machines m ON m.id=s.machine_id LEFT JOIN plans p ON p.id=s.plan_id LEFT JOIN users u ON u.id=s.user_id ORDER BY s.id DESC',
  loans:
    'SELECT l.out_at,i.code,i.name AS item,l.qty,l.returned,l.lost,u.name AS taken_by,l.person AS for_person,p.name AS project,l.due,l.closed_at FROM loans l JOIN items i ON i.id=l.item_id JOIN users u ON u.id=l.user_id LEFT JOIN projects p ON p.id=l.project_id ORDER BY l.id DESC',
  projects:
    'SELECT p.code,p.name,p.status,u.name AS owner,p.start,p.due,p.description,p.outcome FROM projects p LEFT JOIN users u ON u.id=p.owner_id ORDER BY p.id',
  tasks:
    'SELECT t.title,p.name AS project,u.name AS assignee,t.status,t.due,t.blocked,t.created,t.done_at FROM tasks t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN users u ON u.id=t.assignee_id ORDER BY t.id',
  purchases:
    'SELECT r.code,r.title,r.status,rl.label AS item,rl.qty,rl.received,rl.cost,rl.vendor,u.name AS requested_by,r.created FROM reqs r JOIN req_lines rl ON rl.req_id=r.id LEFT JOIN users u ON u.id=r.by_id ORDER BY r.id DESC',
};

// ------------------------------------------------------------------ sign-in
export const DESK_IDLE = 10 * 3600, POCKET_IDLE = 14 * 86400, MAX_AGE = 30 * 86400;
export const token_hash = t => createHash('sha256').update(t).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function me(c) {
  const { id, name, username, email, role, skills, color, must_change } = c.user;
  return { id, name, username, email, role, skills, color, must_change, can: Object.keys(PERMS).filter(p => can(c.user, p)) };
}
function bootstrap(c) {
  const s = db.settings(c);
  return {
    me: me(c), version, demo: c.lab.demo, access: !!c.email, settings: Object.fromEntries(Object.keys(db.DEFAULTS).map(k => [k, s[k]])),
    users: c.all('SELECT id,name,username,role,color,active FROM users ORDER BY name'),
    categories: c.all('SELECT DISTINCT category FROM items ORDER BY category').map(r => r.category), rev: rev(c), unread: unread(c),
  };
}
/** First call of either app: set up, sign in, or start. */
export function state(c) {
  return { ...stage(c), ...(c.lab.source ? { source: c.lab.source } : {}) };
}
function stage(c) {
  if (c.val('SELECT 1 FROM users') === null) return { stage: 'setup', version, access: !!c.email };
  const lab = db.settings(c).lab_name;
  if (c.user) return { stage: 'ready', lab, ...bootstrap(c) };
  return c.email ? { stage: 'stranger', lab, version, email: c.email } : { stage: 'login', lab, version, ...(c.lab.demo ? { demo: true } : {}) };
}
api('GET', '/api/state', null, state, true);

/** The person Cloudflare Access vouched for. They have no Fab OS password, so none can be stolen or forced to change. */
export function by_email(c, email) {
  const u = c.one("SELECT * FROM users WHERE email=? AND email<>'' AND active=1", email);
  return u && { ...u, must_change: 0 };
}

function open_session(c, uid) {
  const t = token(32), at = Date.now() / 1000;
  c.run('DELETE FROM sessions WHERE expires<?', at);
  c.run('INSERT INTO sessions(token,user_id,surface,ua,ip,created,seen,expires) VALUES(?,?,?,?,?,?,?,?)', token_hash(t), uid, c.surface, c.ua.slice(0, 200), c.ip, db.now(), at, at + MAX_AGE);
  c.cookie = t;
  c.user = c.one('SELECT * FROM users WHERE id=?', uid);
}

// ---- slowing down guesses
function throttled(c, keys) {
  const t = Date.now() / 1000;
  for (const [key] of keys) {
    const r = c.one('SELECT until FROM throttle WHERE key=?', key);
    if (r && r.until > t) throw new ApiError(429, `Too many tries. Wait ${Math.max(1, Math.round((r.until - t) / 60))} min and try again.`);
  }
}
function strike(c, keys) {
  const t = Date.now() / 1000;
  for (const [key, allowed] of keys) {
    const old = c.one('SELECT * FROM throttle WHERE key=?', key), fails = (old && t - old.until < 3600 ? old.fails : 0) + 1; // forget after a quiet hour
    const until = fails >= allowed ? t + Math.min(3600, 60 * 2 ** Math.floor((fails - allowed) / 2)) : t;
    c.run('INSERT INTO throttle VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails,until=excluded.until', key, fails, until);
  }
}

/** The setup code is a secret you set when deploying. It proves you own this Cloudflare account. */
function check_code(c) {
  if (c.lab.setup_code.length < 12) throw new ApiError(403, 'This lab has no setup code yet. Run: npx wrangler secret put SETUP_CODE --env lab. Use at least 12 characters.', { field: 'code' });
  const keys = [[`code:${c.ip}`, 5], ['code:all', 40]];
  throttled(c, keys);
  if (same(token_hash(c.text('code', 'Setup code', { max: 100 })), token_hash(c.lab.setup_code))) return;
  strike(c, keys);
  throw new ApiError(403, 'That setup code isn’t right.', { field: 'code', commit: true });
}

/** Create the first lead. Only works on an empty lab, and only with the setup code. */
export function setup(c) {
  if (c.val('SELECT 1 FROM users') !== null) throw new ApiError(409, 'This lab is already set up. Sign in instead.');
  check_code(c);
  const lab = c.text('lab_name', 'Lab name', { required: true, max: 80 }), name = c.text('name', 'Your name', { required: true, max: 80 }), username = clean_username(c), pw = String(c.body.password || '');
  if (!c.email) check_strength(pw, username);
  const uid = c.insert('users', { name, username, email: c.email, role: 'lead', pw: c.email ? '' : hash_pw(pw), created: db.now() });
  c.run("UPDATE meta SET value=? WHERE key='lab_name'", lab);
  if (c.flag('starter', 1)) starter(c);
  if (c.email) c.user = by_email(c, c.email);
  else open_session(c, uid);
  c.log('setup', 'lab', 0, `${lab} set up by ${name}`);
  return { ok: true };
}
api('POST', '/api/setup', null, setup, true);

/** Locked out? The setup code gives a lead a new password, or ties their record to the email they signed in with. */
export function recover(c) {
  if (c.lab.demo) throw new ApiError(403, 'This is switched off in the public demo.');
  check_code(c);
  const u = c.one("SELECT * FROM users WHERE username=? AND role='lead' AND active=1", c.text('username', 'Username', { required: true, max: 60 }).toLowerCase());
  if (!u) bad('No lead has that username.', { field: 'username' });
  c.user = u;
  if (c.email) {
    if (c.val('SELECT 1 FROM users WHERE email=? AND id<>?', c.email, u.id) !== null) bad('Someone else on the team already uses that email.');
    c.update('users', u.id, { email: c.email });
    c.log('recovered', 'user', u.id, `${u.name} linked to ${c.email} with the setup code`);
    return { ok: true };
  }
  const password = temp_password();
  c.update('users', u.id, { pw: hash_pw(password), must_change: 1 });
  c.run('DELETE FROM sessions WHERE user_id=?', u.id);
  c.log('recovered', 'user', u.id, `${u.name} got a new password with the setup code`);
  return { ok: true, password };
}
api('POST', '/api/recover', null, recover, true);

let dummy;
export function login(c) {
  if (c.email) bad('This lab signs you in by email.');
  const name = c.text('username', undefined, { max: 60 }).toLowerCase(), pw = String(c.body.password || '').slice(0, 300), keys = [[`u:${name}`, 5], [`ip:${c.ip}`, 20]];
  if (!c.lab.demo) throttled(c, keys);                                // in the public demo a stranger must not be able to lock everyone out
  const u = c.one('SELECT * FROM users WHERE username=? AND active=1', name);
  const ok = check_pw(pw, u?.pw || (dummy ??= hash_pw(token(8))));    // unknown usernames take as long as known ones
  if (!u || !ok) {
    strike(c, keys);
    c.log('failed sign-in', 'user', u ? u.id : null, `Wrong password for ${name.slice(0, 30)}`);
    throw new ApiError(401, "That username and password don't match.", { commit: true });
  }
  c.run('DELETE FROM throttle WHERE key=?', `u:${name}`);
  open_session(c, u.id);
  c.log('signed in', 'user', u.id, `${u.name} signed in on ${c.surface === 'pocket' ? 'mobile' : 'desktop'}`);
  return { ok: true };
}
api('POST', '/api/login', null, login, true);

export function logout(c) {
  if (c.token) c.run('DELETE FROM sessions WHERE token=?', token_hash(c.token));
  c.cookie = '';
  return { ok: true, access: !!c.email };
}
api('POST', '/api/logout', null, logout, true);

export function my_password(c) {
  if (c.email) bad('You sign in by email, so there’s no password to change.');
  if (!check_pw(String(c.body.current || ''), c.user.pw)) bad("Your current password isn't right.", { field: 'current' });
  const pw = String(c.body.password || '');
  check_strength(pw, c.user.username);
  if (check_pw(pw, c.user.pw)) bad('Choose a different password.', { field: 'password' });
  c.update('users', c.user.id, { pw: hash_pw(pw), must_change: 0 });
  c.run('DELETE FROM sessions WHERE user_id=? AND token<>?', c.user.id, token_hash(c.token));
  c.log('changed password', 'user', c.user.id, `${c.user.name} changed their password`);
  return { ok: true };
}
api('POST', '/api/me/password', 'view', my_password);

function clean_email(c, id = 0) {
  const e = c.text('email', 'Email', { max: 200, required: !!c.email }).toLowerCase();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) bad("That email doesn't look right.", { field: 'email' });
  if (e && c.val('SELECT 1 FROM users WHERE email=? AND id<>?', e, id) !== null) bad('Someone on the team already uses that email.', { field: 'email' });
  return e;
}
export function user_add(c) {
  const role = c.pick('role', ['lead', 'admin', 'trainer', 'intern'], 'intern');
  guard_role(c, role);
  const username = clean_username(c), email = clean_email(c), name = c.text('name', 'Name', { required: true, max: 80 });
  if (c.val('SELECT 1 FROM users WHERE username=?', username) !== null) bad('That username is taken.', { field: 'username' });
  const password = c.email ? null : temp_password();
  const id = c.insert('users', { name, username, email, role, pw: password ? hash_pw(password) : '', must_change: password ? 1 : 0, skills: c.text('skills', undefined, { max: 300 }), color: c.val('SELECT COUNT(*) FROM users') % 8, created: db.now() });
  c.log('created', 'user', id, `Added ${name} as ${role}`);
  return { id, username, email, password };
}
api('POST', '/api/users', 'users', user_add);

export function user_edit(c, id) {
  const u = c.get('users', id, 'person');
  guard_role(c, c.body.role ?? u.role, u);
  const data = collect(c, { name: c => c.text('name', 'Name', { required: true, max: 80 }), username: c => { const x = clean_username(c); if (c.val('SELECT 1 FROM users WHERE username=? AND id<>?', x, id) !== null) bad('That username is taken.', { field: 'username' }); return x; }, email: c => clean_email(c, id), role: c => c.pick('role', ['lead', 'admin', 'trainer', 'intern']), skills: c => c.text('skills', undefined, { max: 300 }), active: c => c.flag('active') }, true);
  if (((data.role ?? u.role) !== 'lead' || data.active === 0) && u.role === 'lead' && u.active && c.val("SELECT COUNT(*) FROM users WHERE role='lead' AND active=1") < 2) bad('The lab needs at least one lead. Make someone else a lead first.');
  const out = { ok: true };
  if (c.flag('reset')) {
    if (c.email) bad('This lab signs people in by email, so there’s no password to reset.');
    out.password = temp_password();
    Object.assign(data, { pw: hash_pw(out.password), must_change: 1 });
  }
  c.update('users', id, data);
  if (out.password || data.active === 0 || (data.role && data.role !== u.role)) c.run('DELETE FROM sessions WHERE user_id=?', id);
  if (data.active === 0) out.open_loans = c.val('SELECT COUNT(*) FROM loans WHERE user_id=? AND closed_at IS NULL', id);
  const changes = Object.entries(data).filter(([k, v]) => !['pw', 'must_change'].includes(k) && u[k] !== v).map(([k, v]) => `${k} → ${v}`);
  c.log('changed', 'user', id, `${u.name}: ${changes.join(', ') || (out.password ? 'password reset' : 'no change')}`);
  return out;
}
api('PATCH', '/api/users/{id}', 'users', user_edit);

// ------------------------------------------------------- backups & downloads
api('GET', '/api/backups', 'backup', c => ({ backups: c.all('SELECT * FROM backups ORDER BY name DESC') }));
api('POST', '/api/backups', 'backup', c => {
  c.log('backed up', 'lab', 0, 'Backup made by hand');
  return makeBackup(c, 'manual');
});
api('POST', '/api/restore', 'restore', c => {
  const who = c.user;
  let data = c.files[0]?.[1], from = c.files[0]?.[0] || '';
  if (!data) {
    from = c.text('name', 'Backup', { required: true, max: 60 });
    data = getBlob(c, 'backup:' + from) || bad('That backup no longer exists.');
  }
  restore(c, data);
  c.user = { id: c.val('SELECT id FROM users WHERE id=?', who.id), name: who.name };
  c.log('restored', 'lab', 0, `${who.name} restored ${from.slice(0, 80)}`);
  c.cookie = '';
  return { ok: true };
});

/** Stop spreadsheet programs from running a cell that starts like a formula. */
const cell = v => {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
/** Files, spreadsheets, backups and QR codes: everything that isn't JSON. */
export function download(c, path) {
  if (path === '/api/qr') return { data: qr((c.query.t || '?').slice(0, 200)), type: 'image/svg+xml', name: 'qr.svg', inline: true, keep: true };
  let m = /^\/api\/file\/(\d{1,15})$/.exec(path);
  if (m) {
    const f = c.get('files', +m[1], 'file');
    check_entity(c, f.entity, f.entity_id);
    const data = getBlob(c, f.path);
    if (!data) throw new ApiError(404, 'That file is missing. It may be from before a restore.');
    const inline = f.mime.startsWith('image/') && !('dl' in c.query);
    return { data, type: inline ? f.mime : 'application/octet-stream', name: f.name, inline, keep: true };
  }
  m = /^\/api\/export\/([a-z]+)\.csv$/.exec(path);
  if (m) {
    c.need('export');
    if (!Object.hasOwn(EXPORTS, m[1])) throw new ApiError(404, 'No such export.');
    const rows = c.all(EXPORTS[m[1]]), head = rows[0] ? Object.keys(rows[0]) : ['empty'];
    c.log('exported', 'lab', 0, `Exported ${m[1]}`);
    return { data: '\ufeff' + [head, ...rows.map(r => Object.values(r))].map(r => r.map(cell).join(',') + '\r\n').join(''), type: 'text/csv; charset=utf-8', name: `${m[1]}-${db.today()}.csv` };
  }
  m = /^\/api\/backup\/(fabos-[\w-]{1,40}\.json\.gz)$/.exec(path);
  if (m) {
    c.need('backup');
    const data = getBlob(c, 'backup:' + m[1]);
    if (!data) throw new ApiError(404, 'That backup no longer exists.');
    c.log('downloaded', 'lab', 0, `Downloaded backup ${m[1]}`);
    return { data, type: 'application/gzip', name: m[1] };
  }
  throw new ApiError(404, 'Not found.');
}
function qr(text) {
  const { data, size } = encode(text, { ecc: 'M', border: 1 });
  const d = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#1b1a17" d="${d}"/></svg>`;
}
