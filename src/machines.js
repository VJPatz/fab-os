// Machines: status, bookings, inductions, planned maintenance and fault tickets.
import * as db from './db.js';
import { ApiError, api, bad, can, fmt } from './core.js';
import { yes, len, list, has, int, round, mod, sum, sorted, DAY, span, Stamp, Day, maxOf } from './util.js';
import { collect } from './stock.js';

export const MACHINE = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  type: c => c.text('type', 'Type', { max: 60 }),
  model: c => c.text('model', 'Model', { max: 120 }),
  serial: c => c.text('serial', 'Serial', { max: 80 }),
  location_id: c => c.ref('location_id', 'locations', 'place'),
  bookable: c => c.flag('bookable', 1),
  induction: c => c.flag('induction'),
  hours: c => c.num('hours', 'Hours', { min: 0, default: 0 }),
  safety: c => c.text('safety', 'Safety notes', { max: 4000 }),
  notes: c => c.text('notes', 'Notes', { max: 4000 }),
  aliases: c => c.text('aliases', 'Other names', { max: 300 }),
};

/** Due by date, by running hours, or whichever comes first. */
export function plan_state(p, hours) {
  let base, due;
  [p.due, p.in_days, p.in_hours] = [null, null, null];
  if (p.every_days) {
    base = p.last_done ? Day.parse(p.last_done.slice(0, 10)) : Day.today();
    due = base.plus(span.days(p.every_days));
    [p.due, p.in_days] = [due.iso(), Math.floor((due - Day.today()) / DAY)];
  }
  if (p.every_hours) {
    p.in_hours = round(p.last_hours + p.every_hours - hours, 1);
  }
  const late = (p.in_days != null && p.in_days < 0) || (p.in_hours != null && p.in_hours <= 0);
  const soon = (p.in_days != null && p.in_days <= 7) || (p.in_hours != null && p.in_hours <= Math.max(5, (p.every_hours || 0) * 0.1));
  p.state = yes(late) ? 'overdue' : yes(soon) ? 'soon' : 'ok';
  return p;
}

export function due_plans(c, states = ['overdue', 'soon']) {
  const out = c
    .all(
      `SELECT p.*, m.name AS machine, m.hours AS mhours, m.code FROM plans p JOIN machines m ON m.id=p.machine_id
        WHERE p.active=1 AND m.status<>'retired'`,
    )
    .map(p => plan_state(p, p.mhours));
  return sorted(
    list(out).filter(p => has(states, p.state)),
    p => [p.state !== 'overdue', p.in_days != null ? p.in_days : 0],
  );
}

export function list_machines(c, where = "WHERE m.status<>'retired'", ...a) {
  let ps;
  const t = db.now().slice(0, 16);
  const out = c.all(
    `SELECT m.*, l.name AS location, (SELECT COUNT(*) FROM tickets t WHERE t.machine_id=m.id AND t.status<>'closed') AS tickets
        FROM machines m LEFT JOIN locations l ON l.id=m.location_id ${where} ORDER BY m.name COLLATE NOCASE`,
    ...list(a),
  );
  const mine = new Set(
    c.all('SELECT machine_id FROM inductions WHERE user_id=? AND (expires IS NULL OR expires>=?)', c.user.id, db.today()).map(r => r.machine_id),
  );
  for (const m of list(out)) {
    m.now = c.one(
      'SELECT b.*, u.name AS who FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.machine_id=? AND b.status=\'booked\' AND b.start<=? AND b."end">? LIMIT 1',
      m.id,
      t,
      t,
    );
    m.next = c.one(
      "SELECT b.*, u.name AS who FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.machine_id=? AND b.status='booked' AND b.start>? ORDER BY b.start LIMIT 1",
      m.id,
      t,
    );
    ps = c.all('SELECT * FROM plans WHERE machine_id=? AND active=1', m.id).map(p => plan_state(p, m.hours));
    m.care = list(ps).some(p => p.state === 'overdue') ? 'overdue' : list(ps).some(p => p.state === 'soon') ? 'soon' : yes(ps) ? 'ok' : 'none';
    m.inducted = has(mine, m.id);
  }
  return out;
}

export function machines(c) {
  return list_machines(c);
}
api('GET', '/api/machines', 'view', machines);

export function machine(c, id) {
  let hrs;
  const found = list_machines(c, 'WHERE m.id=?', id);
  if (!yes(found)) {
    throw new ApiError(404, 'That machine no longer exists.');
  }
  const m = found[0];
  m.plans = c.all('SELECT * FROM plans WHERE machine_id=? AND active=1 ORDER BY id', id).map(p => plan_state(p, m.hours));
  m.services = c.all(
    'SELECT s.*, u.name AS who, p.title AS plan FROM services s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN plans p ON p.id=s.plan_id WHERE s.machine_id=? ORDER BY s.ts DESC LIMIT 50',
    id,
  );
  m.ticket_list = ticket_rows(c, 'WHERE t.machine_id=?', id);
  m.bookings = booking_rows(c, 'AND b.machine_id=? AND b."end">=?', id, db.today());
  m.inducted_people = c.all(
    'SELECT n.*, u.name, b.name AS by_name FROM inductions n JOIN users u ON u.id=n.user_id LEFT JOIN users b ON b.id=n.by_id WHERE n.machine_id=? ORDER BY u.name',
    id,
  );
  m.articles = c.all('SELECT id,title,kind FROM articles WHERE machine_id=? AND active=1', id);
  m.impact = ['down', 'limited'].includes(m.status) ? impact(c, id) : null;
  const closed = list(m.ticket_list).filter(t => yes(t.closed) && ['stops-work', 'safety'].includes(t.severity));
  if (yes(closed)) {
    hrs = list(closed).map(t => (Stamp.parse(t.closed) - Stamp.parse(t.created)) / 1000 / 3600);
    m.repair_hours = round(sum(list(hrs)) / len(hrs), 1);
  }
  m.spent = c.val('SELECT SUM(cost) FROM services WHERE machine_id=?', id);
  return m;
}
api('GET', '/api/machines/{id}', 'view', machine);

// Starting points for common lab machines. Intervals are sensible defaults to edit, not the maker's schedule.
export const TEMPLATES = {
  '3d-printer': {
    name: '3D printer (FDM)',
    type: '3D printer',
    induction: 0,
    safety: `The nozzle and bed stay hot after a print. Let them cool before touching.
Don't reach in while it moves. Stop and report any burning smell.`,
    plans: [
      ['Clean the bed and check first-layer level', 7, null, 'Wipe the plate\nCheck levelling\nRun a first-layer test'],
      ['Clean and grease rails and lead screws', 60, 200, 'Wipe old grease\nApply a thin new film\nMove the axes by hand'],
      ['Check the nozzle, replace if worn', 90, 300, 'Cold pull or brush\nLook for wear\nReplace if the lines are uneven'],
    ],
  },
  laser: {
    name: 'Laser cutter',
    type: 'Laser cutter',
    induction: 1,
    safety: `Never leave it running alone. Keep the extinguisher within reach.
Never cut PVC or vinyl: it releases toxic, corrosive gas.
Extraction on before every cut.`,
    plans: [
      ['Clean the lens and mirrors', 7, 20, 'Power off\nLens tissue and proper cleaner\nCheck for cracks'],
      ['Empty the crumb tray', 7, null, 'Remove offcuts, they catch fire'],
      ['Check extraction and filters', 30, 80, 'Check airflow\nReplace the filter if weak'],
      ['Check beam alignment and coolant', 90, null, 'Test at four corners\nCheck water level and temperature'],
    ],
  },
  drill: {
    name: 'Drill press',
    type: 'Drill',
    induction: 1,
    safety: 'Glasses on, gloves off, hair tied back. Clamp the work.\nTake the chuck key out before switching on.',
    plans: [
      ['Check chuck, belt and guard', 30, null, 'Look for wobble\nCheck belt tension\nTest the stop switch'],
      ['Clean and oil the column', 90, null, ''],
    ],
  },
  cnc: {
    name: 'CNC router',
    type: 'CNC',
    induction: 1,
    safety: 'Glasses and ear protection. Check clamps and the tool path before starting. Stay within reach of the emergency stop.',
    plans: [
      ['Clear chips, check the emergency stop', 7, null, ''],
      ['Lubricate rails and check the spindle', 30, 50, ''],
    ],
  },
  solder: {
    name: 'Soldering station',
    type: 'Soldering',
    induction: 0,
    safety: 'Extraction on. Iron back in the stand every time. Wash your hands afterwards.',
    plans: [
      ['Check tips, stands and cables', 30, null, 'Replace worn tips\nLook for burnt cables'],
      ['Check the fume extractor filter', 60, null, ''],
    ],
  },
  'power-tool': {
    name: 'Power tool',
    type: 'Power tool',
    induction: 1,
    safety: 'Check the cable, guard and switch before use. Unplug it to change a blade or bit.',
    plans: [['Check cable, guard, switch and brushes', 60, null, '']],
  },
};

export function templates(c) {
  return Object.entries(TEMPLATES).map(([k, t]) => ({
    key: k,
    name: t.name,
    type: t.type,
    induction: t.induction,
    safety: t.safety,
    plans: list(t.plans).map(p => p[0]),
  }));
}
api('GET', '/api/machine-templates', 'view', templates);

export function machine_add(c) {
  const data = collect(c, MACHINE, false);
  const tpl = TEMPLATES[c.body.template ?? null] ?? null;
  const id_ = c.insert('machines', { code: db.next_code(c, 'machines', 'MCH', 3), created: db.now(), ...data });
  for (const [title, days, hours, steps] of list(yes(tpl) ? tpl.plans : [])) {
    c.insert('plans', { machine_id: id_, title, every_days: days, every_hours: hours, steps, last_done: db.today(), last_hours: data.hours });
  }
  c.log('created', 'machine', id_, `Added machine ${data.name}`);
  return machine(c, id_);
}
api('POST', '/api/machines', 'machine.edit', machine_add);

export function machine_edit(c, id) {
  const old = c.get('machines', id, 'machine');
  const data = collect(c, MACHINE, true);
  c.update('machines', id, data);
  c.log(
    'changed',
    'machine',
    id,
    `${old.name}: edited ` +
      list(data)
        .filter(k => data[k] !== old[k])
        .join(', '),
  );
  return machine(c, id);
}
api('PATCH', '/api/machines/{id}', 'machine.edit', machine_edit);

/** If this machine stays down, who is affected in the next 14 days? */
export function impact(c, id_) {
  const until = Stamp.now().plus(span.days(14)).iso();
  const bks = booking_rows(c, 'AND b.machine_id=? AND b."end">=? AND b.start<=?', id_, db.now().slice(0, 16), until);
  const [seen, projects] = [new Set(), []];
  for (const b of list(bks)) {
    if (b.project_id && !has(seen, b.project_id)) {
      seen.add(b.project_id);
      projects.push(c.one('SELECT id,name,due FROM projects WHERE id=?', b.project_id));
    }
  }
  const m = c.get('machines', id_, 'machine');
  const alt = list_machines(c, "WHERE m.type=? AND m.type<>'' AND m.id<>? AND m.status='ok'", m.type, id_);
  return { bookings: bks, projects, alternatives: list(alt).map(x => ({ id: x.id, name: x.name })) };
}

export function machine_status(c, id) {
  let block;
  const m = c.get('machines', id, 'machine');
  const to = c.pick('status', ['ok', 'limited', 'down', 'retired']);
  if (to === 'retired') {
    c.need('machine.edit');
  }
  if (to === 'ok') {
    block = c.val("SELECT title FROM tickets WHERE machine_id=? AND status<>'closed' AND severity='safety'", id);
    if (yes(block)) {
      bad(`A safety report is still open: “${block}”. Close it first.`);
    }
  }
  const note = c.text('note', undefined, { max: 400 });
  c.update('machines', id, { status: to });
  if (['down', 'ok'].includes(to) && m.status !== to) {
    c.insert('services', {
      machine_id: id,
      ts: db.now(),
      user_id: c.user.id,
      kind: 'status',
      note: `Marked ${to === 'down' ? 'down' : 'working'}. ${note}`.trim(),
    });
    if (to === 'down') {
      for (const b of list(impact(c, id).bookings)) {
        c.notify([b.user_id], `${m.name} is down. Your booking on ${nice(b.start)} may be affected.`, `/machines/${id}`);
      }
    }
  }
  c.log('status', 'machine', id, `${m.name} is now ${to}` + (yes(note) ? `: ${note}` : ''));
  return machine(c, id);
}
api('POST', '/api/machines/{id}/status', 'machine.status', machine_status);

export function nice(ts) {
  const d = Stamp.parse(ts);
  return `${d.short}, ${d.clock}`;
}

// ---------------------------------------------------------------- maintenance
export const PLAN = {
  title: c => c.text('title', 'Task', { required: true, max: 160 }),
  every_days: c => c.num('every_days', 'Days', { min: 1, max: 3650, whole: true }),
  every_hours: c => c.num('every_hours', 'Hours', { min: 1 }),
  steps: c => c.text('steps', 'Steps', { max: 4000 }),
  active: c => c.flag('active', 1),
  last_done: c => c.date('last_done', 'Last done'),
};

export function plan_add(c, id) {
  const m = c.get('machines', id, 'machine');
  const data = collect(c, PLAN, false);
  if (!data.every_days && !data.every_hours) {
    bad('Set how often: days, running hours, or both.', { field: 'every_days' });
  }
  data.last_done = data.last_done || db.today();
  const pid = c.insert('plans', { machine_id: id, last_hours: m.hours, ...data });
  c.log('created', 'machine', id, `${m.name}: planned “${data.title}”`);
  return { id: pid };
}
api('POST', '/api/machines/{id}/plans', 'machine.edit', plan_add);

export function plan_edit(c, id) {
  const p = c.get('plans', id, 'plan');
  const data = collect(c, PLAN, true);
  const merged = { ...p, ...data };
  if (!merged.every_days && !merged.every_hours) {
    bad('Set how often: days, running hours, or both.', { field: 'every_days' });
  }
  c.update('plans', id, data);
  c.log('changed', 'machine', p.machine_id, `Edited care plan “${p.title}”`);
  return { ok: true };
}
api('PATCH', '/api/plans/{id}', 'machine.edit', plan_edit);

export function care(c) {
  return due_plans(c, ['overdue', 'soon', 'ok']);
}
api('GET', '/api/care', 'view', care);

export function service_add(c, id) {
  let p;
  const m = c.get('machines', id, 'machine');
  const plan = c.ref('plan_id', 'plans', 'care plan');
  const hours = c.num('hours', 'Running hours', { min: 0 });
  if (hours != null && hours < m.hours) {
    bad(`The meter was at ${fmt(m.hours)} hours last time.`, { field: 'hours' });
  }
  if (hours != null) {
    c.update('machines', id, { hours });
  }
  let note = c.text('note', 'What was done', { max: 2000 });
  if (yes(plan)) {
    p = c.get('plans', plan, 'plan');
    if (p.machine_id !== id) {
      bad('That plan is for another machine.');
    }
    c.update('plans', plan, { last_done: db.today(), last_hours: hours != null ? hours : m.hours });
    note = note || p.title;
  } else if (!yes(note)) {
    bad('Say what was done.', { field: 'note' });
  }
  c.insert('services', {
    machine_id: id,
    plan_id: plan,
    ts: db.now(),
    user_id: c.user.id,
    kind: c.pick('kind', ['service', 'repair', 'inspection', 'consumable'], 'service'),
    note,
    cost: c.num('cost', 'Cost', { min: 0 }),
    hours,
  });
  c.log('serviced', 'machine', id, `${m.name}: ${note.slice(0, 120)}`);
  return machine(c, id);
}
api('POST', '/api/machines/{id}/service', 'service', service_add);

// -------------------------------------------------------------------- tickets
export function ticket_rows(c, where = '', ...a) {
  return c.all(
    `SELECT t.*, m.name AS machine, i.name AS item, u.name AS who, s.name AS assignee,
        (SELECT COUNT(*) FROM files f WHERE f.entity='ticket' AND f.entity_id=t.id) AS photos
        FROM tickets t LEFT JOIN machines m ON m.id=t.machine_id LEFT JOIN items i ON i.id=t.item_id LEFT JOIN users u ON u.id=t.by_id LEFT JOIN users s ON s.id=t.assignee_id
        ${where} ORDER BY t.status='closed', CASE t.severity WHEN 'safety' THEN 0 WHEN 'stops-work' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.id DESC LIMIT 300`,
    ...list(a),
  );
}

export function tickets(c) {
  return ticket_rows(c, yes(c.query.all ?? null) ? '' : "WHERE t.status<>'closed'");
}
api('GET', '/api/tickets', 'view', tickets);

export function ticket(c, id) {
  const r = ticket_rows(c, 'WHERE t.id=?', id);
  if (!yes(r)) {
    throw new ApiError(404, 'That report no longer exists.');
  }
  return r[0];
}
api('GET', '/api/tickets/{id}', 'view', ticket);

export function ticket_add(c) {
  const [mid, iid] = [c.ref('machine_id', 'machines', 'machine'), c.ref('item_id', 'items', 'item')];
  const sev = c.pick('severity', ['minor', 'normal', 'stops-work', 'safety'], 'normal');
  const title = c.text('title', "What's wrong", { required: true, max: 160 });
  const twin = c.one("SELECT id,code,title FROM tickets WHERE machine_id=? AND status<>'closed' AND LOWER(title)=LOWER(?)", mid || 0, title);
  if (yes(twin)) {
    throw new ApiError(409, `Already reported as ${twin.code}.`, { twin: twin.id });
  }
  const code = db.next_code(c, 'tickets', 'TKT');
  const id_ = c.insert('tickets', {
    code,
    machine_id: mid,
    item_id: iid,
    title,
    detail: c.text('detail', undefined, { max: 2000 }),
    severity: sev,
    by_id: c.user.id,
    created: db.now(),
  });
  const name = yes(mid) ? c.val('SELECT name FROM machines WHERE id=?', mid) : yes(iid) ? c.val('SELECT name FROM items WHERE id=?', iid) : 'Lab';
  if (yes(mid) && ['safety', 'stops-work'].includes(sev)) {
    c.update('machines', mid, { status: 'down' });
    for (const b of list(impact(c, mid).bookings)) {
      c.notify([b.user_id], `${name} is down. Your booking on ${nice(b.start)} may be affected.`, `/machines/${mid}`);
    }
  }
  c.log('opened', 'ticket', id_, `${name}: ${title}`);
  c.notify(
    c.all("SELECT id FROM users WHERE role IN('lead','admin') AND active=1").map(u => u.id),
    `${sev === 'safety' ? 'Safety: ' : ''}${name}: ${title}`,
    yes(mid) ? `/machines/${mid}` : '/tickets',
  );
  return ticket(c, id_);
}
api('POST', '/api/tickets', 'ticket.new', ticket_add);

export function ticket_edit(c, id) {
  let to, fix, left;
  const t = c.get('tickets', id, 'report');
  const data = collect(
    c,
    {
      assignee_id: c => c.ref('assignee_id', 'users', 'person'),
      title: c => c.text('title', 'What’s wrong', { required: true, max: 160 }),
      detail: c => c.text('detail', undefined, { max: 2000 }),
      severity: c => c.pick('severity', ['minor', 'normal', 'stops-work', 'safety']),
      fix: c => c.text('fix', undefined, { max: 2000 }),
    },
    true,
  );
  if (has(c.body, 'status')) {
    to = c.pick('status', ['open', 'fixing', 'closed']);
    data.status = to;
    if (to === 'closed') {
      fix = data.fix ?? t.fix;
      if (!yes(fix)) {
        bad('Write one line on what fixed it. It helps next time.', { field: 'fix' });
      }
      data.closed = db.now();
      if (t.machine_id) {
        c.insert('services', {
          machine_id: t.machine_id,
          ts: db.now(),
          user_id: c.user.id,
          kind: 'repair',
          note: `${t.title}: ${fix}`,
          cost: c.num('cost', 'Cost', { min: 0 }),
        });
      }
    } else {
      data.closed = null;
    }
  }
  c.update('tickets', id, data);
  if ((data.status ?? null) === 'closed' && t.machine_id) {
    left = c.val("SELECT COUNT(*) FROM tickets WHERE machine_id=? AND status<>'closed' AND severity IN('safety','stops-work')", t.machine_id);
    if (!yes(left) && c.val('SELECT status FROM machines WHERE id=?', t.machine_id) === 'down') {
      c.update('machines', t.machine_id, { status: 'ok' });
    }
  }
  if (yes(data.assignee_id ?? null)) {
    c.notify([data.assignee_id], `${t.code} is yours: ${t.title}`, t.machine_id ? `/machines/${t.machine_id}` : '/tickets');
  }
  if ((data.status ?? null) === 'closed') {
    c.notify([t.by_id], `Fixed: ${t.title}`, t.machine_id ? `/machines/${t.machine_id}` : '/tickets');
  }
  c.log(
    'changed',
    'ticket',
    id,
    `${t.code} ${t.title}: ` +
      Object.entries(data)
        .map(([k, v]) => `${k} → ${v}`)
        .join(', ')
        .slice(0, 300),
  );
  return ticket(c, id);
}
api('PATCH', '/api/tickets/{id}', 'ticket.fix', ticket_edit);

// ----------------------------------------------------------------- inductions
export function induct(c, id) {
  const m = c.get('machines', id, 'machine');
  const uid = c.ref('user_id', 'users', 'person', true);
  if (
    c.user.role === 'trainer' &&
    !c.val('SELECT 1 FROM inductions WHERE user_id=? AND machine_id=? AND (expires IS NULL OR expires>=?)', c.user.id, id, db.today())
  ) {
    throw new ApiError(403, 'You need to be inducted on this machine before you can induct others.');
  }
  const name = c.val('SELECT name FROM users WHERE id=?', uid);
  if (c.flag('remove')) {
    c.run('DELETE FROM inductions WHERE user_id=? AND machine_id=?', uid, id);
    c.log('removed', 'machine', id, `${name} is no longer inducted on ${m.name}`);
  } else {
    c.run(
      'INSERT INTO inductions(user_id,machine_id,by_id,ts,expires) VALUES(?,?,?,?,?) ON CONFLICT(user_id,machine_id) DO UPDATE SET by_id=excluded.by_id,ts=excluded.ts,expires=excluded.expires',
      uid,
      id,
      c.user.id,
      db.now(),
      c.date('expires'),
    );
    c.log('inducted', 'machine', id, `${name} inducted on ${m.name}`);
    c.notify([uid], `You're cleared to use ${m.name}`, `/machines/${id}`);
  }
  return machine(c, id);
}
api('POST', '/api/machines/{id}/induct', 'induct', induct);

// ------------------------------------------------------------------- bookings
export function booking_rows(c, where = '', ...a) {
  return c.all(
    `SELECT b.*, m.name AS machine, u.name AS who, p.name AS project FROM bookings b JOIN machines m ON m.id=b.machine_id JOIN users u ON u.id=b.user_id
        LEFT JOIN projects p ON p.id=b.project_id WHERE b.status<>'cancelled' ${where} ORDER BY b.start`,
    ...list(a),
  );
}

export function bookings(c) {
  const a = (c.query.from ?? null) || db.today();
  const z = (c.query.to ?? null) || Day.today().plus(span.days(14)).iso();
  return booking_rows(c, 'AND b."end">=? AND b.start<=?', a, z + 'T23:59');
}
api('GET', '/api/bookings', 'view', bookings);

export function clash(c, mid, start, end, skip = 0) {
  return c.one(
    'SELECT b.*, u.name AS who FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.machine_id=? AND b.status=\'booked\' AND b.start<? AND b."end">? AND b.id<>? ORDER BY b.start LIMIT 1',
    mid,
    end,
    start,
    skip,
  );
}

/** Next openings inside lab hours that fit the wanted length. */
export function free_slots(c, mid, start, minutes, count = 3) {
  let day, opens, closes, hit;
  const s = db.settings(c);
  const [length, out] = [span.minutes(minutes), []];
  const now = Stamp.now().with({ second: 0, microsecond: 0 });
  let t = maxOf([Stamp.parse(start), now]);
  t = t.plus(span.minutes(mod(-t.minute, 15)));
  const limit = t.plus(span.days(14));
  while (t < limit && len(out) < count) {
    day = t.date().iso();
    [opens, closes] = [Stamp.parse(`${day}T${s.open_from}`), Stamp.parse(`${day}T${s.open_to}`)];
    t = maxOf([t, opens]);
    if (t.plus(length) > closes || length > closes - opens) {
      t = opens.plus(span.days(1));
      continue;
    }
    hit = clash(c, mid, t.iso('minutes'), t.plus(length).iso('minutes'));
    if (yes(hit)) {
      t = Stamp.parse(hit.end);
      t = t.plus(span.minutes(mod(-t.minute, 15)));
      continue;
    }
    out.push({ start: t.iso('minutes'), end: t.plus(length).iso('minutes') });
    t = t.plus(length);
  }
  return out;
}

export function check_booking(c, m, user_id, start, end, skip = 0) {
  let mins;
  if (end <= start) {
    bad('The end time must be after the start.', { field: 'end' });
  }
  if (Stamp.parse(end) - Stamp.parse(start) > span.hours(72)) {
    bad("Bookings can't be longer than 72 hours.", { field: 'end' });
  }
  if (end < db.now().slice(0, 16)) {
    bad('That time has already passed.', { field: 'start' });
  }
  if (['down', 'retired'].includes(m.status)) {
    throw new ApiError(409, `${m.name} is ${m.status === 'down' ? 'down' : 'retired'} right now.`, { alternatives: impact(c, m.id).alternatives });
  }
  if (!m.bookable) {
    bad(`${m.name} doesn't need booking.`);
  }
  if (
    m.induction &&
    !c.val('SELECT 1 FROM inductions WHERE user_id=? AND machine_id=? AND (expires IS NULL OR expires>=?)', user_id, m.id, start.slice(0, 10))
  ) {
    throw new ApiError(403, `${m.name} needs an induction first. Ask a trainer to clear you.`);
  }
  const hit = clash(c, m.id, start, end, skip);
  if (yes(hit)) {
    mins = int((Stamp.parse(end) - Stamp.parse(start)) / 1000 / 60);
    throw new ApiError(409, `${hit.who} has it from ${nice(hit.start)}.`, { slots: free_slots(c, m.id, start, mins) });
  }
}

export function booking_add(c) {
  const m = c.get('machines', c.ref('machine_id', 'machines', 'machine', true), 'machine');
  const [start, end] = [c.when('start', 'Start'), c.when('end', 'End')];
  check_booking(c, m, c.user.id, start, end);
  const id_ = c.insert('bookings', {
    machine_id: m.id,
    user_id: c.user.id,
    project_id: c.ref('project_id', 'projects', 'project'),
    start,
    end,
    purpose: c.text('purpose', undefined, { max: 200 }),
  });
  c.log('booked', 'machine', m.id, `${c.user.name} booked ${m.name} for ${nice(start)}`);
  return booking_rows(c, 'AND b.id=?', id_)[0];
}
api('POST', '/api/bookings', 'book', booking_add);

export function booking_edit(c, id) {
  let used;
  const b = c.get('bookings', id, 'booking');
  if (b.user_id !== c.user.id && !can(c.user, 'machine.edit')) {
    throw new ApiError(403, "This is someone else's booking.");
  }
  if (c.flag('cancel')) {
    c.update('bookings', id, { status: 'cancelled' });
    c.notify([b.user_id], 'Your machine booking was cancelled', `/machines/${b.machine_id}`);
    c.log('cancelled', 'machine', b.machine_id, `Cancelled a booking for ${nice(b.start)}`);
    return { ok: true };
  }
  if (c.flag('finish')) {
    if (b.status !== 'booked') {
      bad('This booking is already closed.');
    }
    used = c.num('used_hours', 'Hours used', { min: 0, max: 200 });
    if (used == null) {
      used = round((Stamp.parse(b.end) - Stamp.parse(b.start)) / 1000 / 3600, 1);
    }
    c.update('bookings', id, { status: 'done', used_hours: used });
    c.run('UPDATE machines SET hours=ROUND(hours+?,2) WHERE id=?', used, b.machine_id);
    c.log('finished', 'machine', b.machine_id, `Used for ${fmt(used)} h`);
    return { ok: true };
  }
  if (b.status === 'done') {
    // hours typed wrong: the meter moves by the difference
    used = c.num('used_hours', 'Hours used', { required: true, min: 0, max: 200 });
    c.update('bookings', id, { used_hours: used });
    c.run('UPDATE machines SET hours=MAX(0,ROUND(hours+?,2)) WHERE id=?', used - (b.used_hours || 0), b.machine_id);
    c.log('changed', 'machine', b.machine_id, `Corrected hours used: ${fmt(b.used_hours || 0)} to ${fmt(used)}`);
    return { ok: true };
  }
  if (b.status !== 'booked') {
    bad('That booking was cancelled. Make a new one.');
  }
  const m = c.get('machines', b.machine_id, 'machine');
  const [start, end] = [c.when('start'), c.when('end')];
  check_booking(c, m, b.user_id, start, end, id);
  c.update('bookings', id, { start, end, ...collect(c, { project_id: c => c.ref('project_id', 'projects', 'project'), purpose: c => c.text('purpose', undefined, { max: 200 }) }, true) });
  c.log('moved', 'machine', m.id, `Booking moved to ${nice(start)}`);
  return { ok: true };
}
api('PATCH', '/api/bookings/{id}', 'book', booking_edit);
