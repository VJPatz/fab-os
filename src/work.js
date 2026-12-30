// Projects, tasks, parts lists, programs, sessions, learners and ventures.
import * as db from './db.js';
import { ApiError, api, bad, can, fmt } from './core.js';
import { yes, isDict, len, list, has, str, int, round, sum, maxOf, range, sorted, splitWords, isDigits, DAY, span, Stamp, Day } from './util.js';
import { collect, kit_state } from './stock.js';
import { TEMPLATES, enrich, from_program, from_template } from './programs.js';

// ------------------------------------------------------------------- projects
export const PROJECT = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  status: c => c.pick('status', ['idea', 'active', 'hold', 'done', 'archived'], 'active'),
  owner_id: c => c.ref('owner_id', 'users', 'owner'),
  program_id: c => c.ref('program_id', 'programs', 'program'),
  venture_id: c => c.ref('venture_id', 'ventures', 'venture'),
  start: c => c.date('start'),
  due: c => c.date('due', 'Due date'),
  description: c => c.text('description', undefined, { max: 6000 }),
  outcome: c => c.text('outcome', undefined, { max: 6000 }),
  tags: c => c.text('tags', undefined, { max: 200 }),
};

export function may_edit(c, p) {
  if (can(c.user, 'item.edit')) {
    return true;
  }
  return (
    c.user.role === 'trainer' && (p.owner_id === c.user.id || !!c.val('SELECT 1 FROM members WHERE project_id=? AND user_id=?', p.id, c.user.id))
  );
}

export function must_edit(c, pid) {
  const p = c.get('projects', pid, 'project');
  if (!may_edit(c, p)) {
    throw new ApiError(403, "Only this project's team, an admin or the lead can change it.");
  }
  return p;
}

/** A score out of 100 that always explains itself. No hidden weights. */
export function health(c, p) {
  if (p.status !== 'active') {
    return { score: null, state: p.status, why: [] };
  }
  let [t, score, why] = [db.today(), 100, []];
  const hit = (points, text) => {
    score -= points;
    why.push(text);
  };
  const late = c.val("SELECT COUNT(*) FROM tasks WHERE project_id=? AND status<>'done' AND due<?", p.id, t);
  if (yes(late)) {
    hit(Math.min(30, 8 * late), `${late} task${late > 1 ? 's' : ''} overdue`);
  }
  const blocked = c.val("SELECT COUNT(*) FROM tasks WHERE project_id=? AND status='blocked'", p.id);
  if (yes(blocked)) {
    hit(Math.min(20, 10 * blocked), `${blocked} task${blocked > 1 ? 's' : ''} blocked`);
  }
  const ms = c.val('SELECT COUNT(*) FROM milestones WHERE project_id=? AND done_at IS NULL AND due<?', p.id, t);
  if (yes(ms)) {
    hit(Math.min(30, 15 * ms), `${ms} milestone${ms > 1 ? 's' : ''} missed`);
  }
  const short = bom_rows(c, p.id).filter(b => b.short > 0);
  if (yes(short)) {
    hit(Math.min(20, 5 * len(short)), `${len(short)} part${len(short) > 1 ? 's' : ''} short`);
  }
  const down = c.all(
    "SELECT DISTINCT m.name FROM bookings b JOIN machines m ON m.id=b.machine_id WHERE b.project_id=? AND b.status='booked' AND b.\"end\">=? AND m.status='down'",
    p.id,
    db.now().slice(0, 16),
  );
  if (yes(down)) {
    hit(
      15,
      'Booked machine is down: ' +
        list(down)
          .map(d => d.name)
          .join(', '),
    );
  }
  if (p.due && p.due < t) {
    hit(25, `Past its due date by ${Math.floor((Day.today() - Day.parse(p.due)) / DAY)} days`);
  }
  const last =
    c.val(
      "SELECT MAX(ts) FROM (SELECT MAX(ts) ts FROM notes WHERE entity='project' AND entity_id=? UNION SELECT MAX(done_at) FROM tasks WHERE project_id=? UNION SELECT MAX(ts) FROM moves WHERE project_id=?)",
      p.id,
      p.id,
      p.id,
    ) || p.created;
  const quiet = Math.floor((Stamp.now() - Stamp.parse(last)) / DAY);
  if (quiet >= 14) {
    hit(10, `No activity for ${quiet} days`);
  }
  score = Math.max(0, score);
  return { score, state: score >= 80 ? 'good' : score >= 55 ? 'watch' : 'risk', why };
}

export function bom_rows(c, pid) {
  let free;
  const out = c.all(
    `SELECT b.*, i.code, i.unit, i.cost, i.status AS istatus, (SELECT SUM(qty) FROM stock s WHERE s.item_id=b.item_id) AS have,
        (SELECT COUNT(*) FROM stock s WHERE s.item_id=b.item_id AND qty IS NULL) AS uncounted,
        (SELECT COALESCE(SUM(x.reserved),0) FROM bom x JOIN projects p ON p.id=x.project_id WHERE x.item_id=b.item_id AND x.project_id<>b.project_id AND p.status IN('active','idea','hold')) AS others
        FROM bom b LEFT JOIN items i ON i.id=b.item_id WHERE b.project_id=? ORDER BY b.id`,
    pid,
  );
  for (const b of list(out)) {
    b.left = Math.max(0, round(b.qty - b.issued, 3));
    if (!b.item_id) {
      [b.short, b.state] = [b.left, 'not-stocked'];
    } else if (b.have == null || b.uncounted) {
      [b.short, b.state] = [0, 'uncounted'];
      if (b.left === 0) {
        b.state = 'issued';
      }
    } else {
      free = Math.max(0, b.have - b.others);
      b.free = free;
      b.short = Math.max(0, round(b.left - free, 3));
      b.state = b.left === 0 ? 'issued' : yes(b.short) ? 'short' : 'ready';
    }
  }
  return out;
}

export function project_rows(c, where = "WHERE p.status<>'archived'", ...a) {
  const out = c.all(
    `SELECT p.*, u.name AS owner, g.name AS program, v.name AS venture, (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id) AS tasks,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id AND t.status='done') AS tasks_done FROM projects p LEFT JOIN users u ON u.id=p.owner_id
        LEFT JOIN programs g ON g.id=p.program_id LEFT JOIN ventures v ON v.id=p.venture_id ${where}
        ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'idea' THEN 1 WHEN 'hold' THEN 2 ELSE 3 END, COALESCE(p.due,'9999'), p.name`,
    ...list(a),
  );
  for (const p of list(out)) {
    p.health = health(c, p);
    p.editable = may_edit(c, p);
  }
  return out;
}

export function projects(c) {
  return project_rows(c, yes(c.query.all ?? null) ? '' : "WHERE p.status<>'archived'");
}
api('GET', '/api/projects', 'view', projects);

export function task_rows(c, where = '', ...a) {
  const out = c.all(
    `SELECT t.*, u.name AS assignee, p.name AS project, g.name AS program, g.id AS in_program FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN projects p ON p.id=t.project_id
        LEFT JOIN programs g ON g.id=COALESCE(t.program_id,p.program_id) ${where}
        ORDER BY t.status='done', COALESCE(t.due,'9999'), t.priority, t.id`,
    ...list(a),
  );
  for (const t of list(out)) {
    t.late = !!(t.due && t.due < db.today() && t.status !== 'done');
  }
  return out;
}

export function project(c, id) {
  const r = project_rows(c, 'WHERE p.id=?', id);
  if (!yes(r)) {
    throw new ApiError(404, 'That project no longer exists.');
  }
  const p = r[0];
  p.members = c.all('SELECT u.id,u.name,u.role,u.color FROM members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? ORDER BY u.name', id);
  p.task_list = task_rows(c, 'WHERE t.project_id=?', id);
  p.milestones = c.all("SELECT * FROM milestones WHERE project_id=? ORDER BY COALESCE(due,'9999'), id", id);
  p.bom = bom_rows(c, id);
  p.bookings = c.all(
    `SELECT b.*, m.name AS machine, m.status AS mstatus, u.name AS who FROM bookings b JOIN machines m ON m.id=b.machine_id JOIN users u ON u.id=b.user_id
        WHERE b.project_id=? AND b.status<>'cancelled' ORDER BY b.start DESC LIMIT 30`,
    id,
  );
  p.people = c.all('SELECT id,name,status FROM people WHERE project_id=?', id);
  p.loans = c.all(
    'SELECT l.id,i.name AS item,l.qty-l.returned-l.lost AS left,l.due,u.name AS who FROM loans l JOIN items i ON i.id=l.item_id JOIN users u ON u.id=l.user_id WHERE l.project_id=? AND l.closed_at IS NULL',
    id,
  );
  p.spent = round(sum(list(p.bom).map(b => (b.cost || 0) * b.issued)), 2);
  p.machine_hours = c.val("SELECT ROUND(SUM(used_hours),1) FROM bookings WHERE project_id=? AND status='done'", id) || 0;
  p.articles = c.all('SELECT id,title,kind FROM articles WHERE project_id=? AND active=1', id);
  return p;
}
api('GET', '/api/projects/{id}', 'view', project);

export function project_add(c) {
  let src, gap;
  const data = collect(c, PROJECT, false);
  data.owner_id = data.owner_id || c.user.id;
  data.start = data.start || db.today();
  if (data.due && data.due < data.start) {
    bad('The due date is before the start.', { field: 'due' });
  }
  const id_ = c.insert('projects', { code: db.next_code(c, 'projects', 'PRJ', 3), created: db.now(), ...data });
  c.run('INSERT OR IGNORE INTO members VALUES(?,?)', id_, data.owner_id);
  const copy = c.ref('copy_from', 'projects', 'project');
  if (yes(copy)) {
    src = c.get('projects', copy, 'project');
    gap = Math.floor((Day.parse(data.start) - Day.parse(src.start || src.created.slice(0, 10))) / DAY);
    const slide = d => {
      return yes(d) ? Day.parse(d).plus(span.days(gap)).iso() : null;
    };
    for (const t of c.all('SELECT * FROM tasks WHERE project_id=? ORDER BY id', copy)) {
      c.insert('tasks', {
        project_id: id_,
        title: t.title,
        detail: t.detail,
        priority: t.priority,
        due: slide(t.due),
        by_id: c.user.id,
        created: db.now(),
      });
    }
    for (const m of c.all('SELECT * FROM milestones WHERE project_id=?', copy)) {
      c.insert('milestones', { project_id: id_, title: m.title, due: slide(m.due) });
    }
    for (const b of c.all('SELECT * FROM bom WHERE project_id=?', copy)) {
      c.insert('bom', { project_id: id_, item_id: b.item_id, label: b.label, qty: b.qty, note: b.note });
    }
  }
  c.log('created', 'project', id_, `Started project ${data.name}`);
  c.notify([data.owner_id], `You own a new project: ${data.name}`, `/projects/${id_}`);
  return project(c, id_);
}
api('POST', '/api/projects', 'project.new', project_add);

export function project_edit(c, id) {
  const old = must_edit(c, id);
  const data = collect(c, PROJECT, true);
  if (has(data, 'owner_id') && data.owner_id) {
    c.run('INSERT OR IGNORE INTO members VALUES(?,?)', id, data.owner_id);
  }
  if (Array.isArray(c.body.members ?? null)) {
    c.run('DELETE FROM members WHERE project_id=?', id);
    for (const uid of list(
      new Set([
        ...list(
          new Set(
            list(c.body.members)
              .filter(u => isDigits(str(u)))
              .map(u => int(u)),
          ),
        ),
        ...list(new Set([(data.owner_id ?? null) || old.owner_id])),
      ]),
    )) {
      if (yes(uid) && c.val('SELECT 1 FROM users WHERE id=?', uid)) {
        c.run('INSERT OR IGNORE INTO members VALUES(?,?)', id, uid);
      }
    }
  }
  c.update('projects', id, data);
  if (['done', 'archived'].includes(data.status ?? null)) {
    c.run('UPDATE bom SET reserved=0 WHERE project_id=?', id);
  }
  c.log(
    'changed',
    'project',
    id,
    `${old.name}: ` +
      (Object.entries(data)
        .filter(([k, v]) => old[k] !== v)
        .map(([k, v]) => `${k} → ${str(v).slice(0, 50)}`)
        .join(', ') || 'team updated'),
  );
  return project(c, id);
}
api('PATCH', '/api/projects/{id}', 'view', project_edit);

export function milestone_add(c, id) {
  must_edit(c, id);
  const mid = c.insert('milestones', { project_id: id, title: c.text('title', 'Milestone', { required: true, max: 160 }), due: c.date('due') });
  c.log('changed', 'project', id, 'Added milestone ' + c.text('title'));
  return { id: mid };
}
api('POST', '/api/projects/{id}/milestones', 'view', milestone_add);

export function milestone_edit(c, id) {
  let data;
  const m = c.get('milestones', id, 'milestone');
  must_edit(c, m.project_id);
  if (c.flag('remove')) {
    c.run('DELETE FROM milestones WHERE id=?', id);
  } else {
    data = collect(
      c,
      { title: c => c.text('title', 'Milestone', { required: true, max: 160 }), due: c => c.date('due'), done: c => c.flag('done') },
      true,
    );
    if (has(data, 'done')) {
      data.done_at = yes(delete data['done']) ? db.now() : null;
    }
    c.update('milestones', id, data);
  }
  c.log('changed', 'project', m.project_id, `Milestone “${m.title}” updated`);
  return { ok: true };
}
api('PATCH', '/api/milestones/{id}', 'view', milestone_edit);

export function bom_add(c, id) {
  must_edit(c, id);
  const item_id = c.ref('item_id', 'items', 'item');
  const label = c.text('label', 'Part', { max: 160 }) || (yes(item_id) ? c.val('SELECT name FROM items WHERE id=?', item_id) : '');
  if (!yes(label)) {
    bad('Choose or name a part.', { field: 'label' });
  }
  const qty = c.qty();
  const twin = yes(item_id) ? c.one('SELECT * FROM bom WHERE project_id=? AND item_id=?', id, item_id) : null;
  if (yes(twin)) {
    c.update('bom', twin.id, { qty: round(twin.qty + qty, 3) });
  } else {
    c.insert('bom', { project_id: id, item_id, label, qty, note: c.text('note', undefined, { max: 200 }) });
  }
  c.log('changed', 'project', id, `Parts list: ${fmt(qty)} × ${label}`);
  return project(c, id);
}
api('POST', '/api/projects/{id}/bom', 'view', bom_add);

export function bom_edit(c, id) {
  let data;
  const b = c.get('bom', id, 'part');
  must_edit(c, b.project_id);
  if (c.flag('remove')) {
    c.run('DELETE FROM bom WHERE id=?', id);
    c.log('changed', 'project', b.project_id, `Parts list: removed ${b.label}`);
  } else {
    data = collect(
      c,
      { qty: c => c.qty(), note: c => c.text('note', undefined, { max: 200 }), item_id: c => c.ref('item_id', 'items', 'item') },
      true,
    );
    c.update('bom', id, data);
    c.log('changed', 'project', b.project_id, `Parts list: edited ${b.label}`);
  }
  return project(c, b.project_id);
}
api('PATCH', '/api/bom/{id}', 'view', bom_edit);

/** Hold what is free for this project; report exactly what is short. */
export function reserve(c, id) {
  must_edit(c, id);
  let [held, short] = [0, []];
  for (const b of bom_rows(c, id)) {
    if (b.left <= 0) {
      continue;
    }
    if (b.state === 'not-stocked') {
      short.push({ item_id: null, label: b.label, qty: b.left });
    } else if (b.state === 'uncounted') {
      c.update('bom', b.id, { reserved: b.left });
      held += 1;
    } else {
      c.update('bom', b.id, { reserved: Math.min(b.left, b.free) });
      held += b.free > 0;
      if (yes(b.short)) {
        short.push({ item_id: b.item_id, label: b.label, qty: b.short });
      }
    }
  }
  c.log('reserved', 'project', id, `Reserved parts, ${len(short)} short`);
  return { held, short, project: project(c, id) };
}
api('POST', '/api/projects/{id}/reserve', 'view', reserve);

// ---------------------------------------------------------------------- tasks
export const TASK = {
  title: c => c.text('title', 'Task', { required: true, max: 200 }),
  detail: c => c.text('detail', undefined, { max: 4000 }),
  assignee_id: c => c.ref('assignee_id', 'users', 'person'),
  due: c => c.date('due'),
  priority: c => c.num('priority', undefined, { min: 1, max: 3, default: 2, whole: true }),
};

export function tasks(c) {
  if (yes(c.query.mine ?? null)) {
    return task_rows(c, "WHERE t.assignee_id=? AND (t.status<>'done' OR t.done_at>=?)", c.user.id, Stamp.now().plus(-span.days(2)).iso());
  }
  return task_rows(
    c,
    "LEFT JOIN projects q ON q.id=t.project_id WHERE (t.status<>'done' OR t.done_at>=?) AND COALESCE(q.status,'active')<>'archived'",
    Stamp.now().plus(-span.days(14)).iso(),
  );
}
api('GET', '/api/tasks', 'view', tasks);

export function task_add(c) {
  const data = collect(c, TASK, false);
  const pid = c.ref('project_id', 'projects', 'project');
  if (c.user.role === 'intern') {
    data.assignee_id = data.assignee_id || c.user.id;
    if (data.assignee_id !== c.user.id) {
      throw new ApiError(403, 'You can add tasks for yourself. Ask a trainer to assign work to others.');
    }
    if (yes(pid) && !c.val('SELECT 1 FROM members WHERE project_id=? AND user_id=?', pid, c.user.id)) {
      throw new ApiError(403, "You're not on that project's team yet.");
    }
  } else if (yes(pid)) {
    must_edit(c, pid);
  }
  // a task under a project already belongs to that project's program
  const gid = pid ? null : c.ref('program_id', 'programs', 'program');
  const id_ = c.insert('tasks', { project_id: pid, program_id: gid, by_id: c.user.id, created: db.now(), ...data });
  c.log('created', 'task', id_, `Task: ${data.title}`);
  c.notify([data.assignee_id], `New task: ${data.title}`, yes(pid) ? `/projects/${pid}` : gid ? `/programs/${gid}/plan` : '/');
  return task_rows(c, 'WHERE t.id=?', id_)[0];
}
api('POST', '/api/tasks', 'view', task_add);

export function task_edit(c, id) {
  let owner;
  const t = c.get('tasks', id, 'task');
  const own = t.assignee_id === c.user.id || t.by_id === c.user.id;
  if (!yes(own) && !can(c.user, 'item.edit')) {
    const run = t.program_id && can(c.user, 'program.run') && c.val('SELECT owner_id FROM programs WHERE id=?', t.program_id) === c.user.id;
    if (!run && (!t.project_id || !may_edit(c, c.get('projects', t.project_id, 'project')))) {
      throw new ApiError(403, 'This task belongs to someone else.');
    }
  }
  if (c.flag('remove')) {
    if (c.user.role === 'intern' && t.by_id !== c.user.id) {
      throw new ApiError(403, 'Ask a trainer to remove this task.');
    }
    c.run('DELETE FROM tasks WHERE id=?', id);
    c.log('removed', 'task', id, `Removed task: ${t.title}`);
    return { ok: true };
  }
  const data = collect(c, TASK, true);
  if (c.user.role === 'intern' && (data.assignee_id ?? t.assignee_id) !== t.assignee_id) {
    throw new ApiError(403, 'Ask a trainer to reassign this.');
  }
  if (has(c.body, 'status')) {
    data.status = c.pick('status', ['todo', 'doing', 'blocked', 'done']);
    data.blocked = c.text('blocked', 'Reason', { max: 300 });
    if (data.status === 'blocked' && !yes(data.blocked)) {
      bad("Say what's blocking it, so someone can help.", { field: 'blocked' });
    }
    data.done_at = data.status === 'done' ? db.now() : null;
  }
  if (has(c.body, 'project_id')) {
    const to = c.ref('project_id', 'projects', 'project');
    if (to !== t.project_id) {
      if (to && c.user.role !== 'intern') must_edit(c, to);
      else if (c.user.role === 'intern') throw new ApiError(403, 'Ask a trainer to move this task.');
      data.project_id = to;
      if (to) data.program_id = null;
    }
  }
  if (has(c.body, 'program_id') && !(data.project_id ?? (has(data, 'project_id') ? null : t.project_id)) && (can(c.user, 'item.edit') || t.by_id === c.user.id)) data.program_id = c.ref('program_id', 'programs', 'program');
  c.update('tasks', id, data);
  if ((data.status ?? null) === 'blocked') {
    owner = t.project_id ? c.val('SELECT owner_id FROM projects WHERE id=?', t.project_id) : t.program_id ? c.val('SELECT owner_id FROM programs WHERE id=?', t.program_id) : t.by_id;
    c.notify([owner, t.by_id], `Blocked: ${t.title} (${data.blocked})`, t.project_id ? `/projects/${t.project_id}` : t.program_id ? `/programs/${t.program_id}/plan` : '/');
  }
  if (yes(data.assignee_id ?? null) && data.assignee_id !== t.assignee_id) {
    c.notify([data.assignee_id], `Task for you: ${t.title}`, t.project_id ? `/projects/${t.project_id}` : t.program_id ? `/programs/${t.program_id}/plan` : '/');
  }
  c.log(
    'changed',
    'task',
    id,
    `${t.title}: ` +
      Object.entries(data)
        .filter(([k, v]) => k !== 'done_at' && (t[k] ?? null) !== v)
        .map(([k, v]) => `${k} → ${v}`)
        .join(', ')
        .slice(0, 300),
  );
  return task_rows(c, 'WHERE t.id=?', id)[0];
}
api('PATCH', '/api/tasks/{id}', 'view', task_edit);

// ------------------------------------------------------------------- programs
export const PROGRAM = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  kind: c => c.pick('kind', ['mentorship', 'stem', 'workshop', 'internship', 'other'], 'mentorship'),
  status: c => c.pick('status', ['planned', 'active', 'paused', 'closed'], 'active'),
  owner_id: c => c.ref('owner_id', 'users', 'owner'),
  start: c => c.date('start'),
  end: c => c.date('end'),
  seats: c => c.num('seats', undefined, { min: 1, max: 10000, whole: true }),
  description: c => c.text('description', undefined, { max: 4000 }),
  success: c => c.text('success', undefined, { max: 1000 }),
  budget: c => c.num('budget', 'Budget', { min: 0 }),
};

export function programs(c) {
  return c.all(
    `SELECT g.*, u.name AS owner, (SELECT COUNT(*) FROM people WHERE program_id=g.id AND status IN('enrolled','active')) AS active_people,
        (SELECT COUNT(*) FROM people WHERE program_id=g.id AND status='enquiry') AS enquiries, (SELECT COUNT(*) FROM people WHERE program_id=g.id AND status='completed') AS completed,
        (SELECT COUNT(*) FROM people WHERE program_id=g.id) AS total, (SELECT COUNT(*) FROM projects WHERE program_id=g.id AND status='active') AS projects,
        (SELECT MIN(start) FROM meets WHERE program_id=g.id AND status='planned' AND start>=?) AS next_meet,
        (SELECT ROUND(100.0*SUM(present)/COUNT(*)) FROM attendance a JOIN meets m ON m.id=a.meet_id WHERE m.program_id=g.id) AS attendance
        FROM programs g LEFT JOIN users u ON u.id=g.owner_id ORDER BY g.status='closed', g.name`,
    db.today(),
  ).map(g => (can(c.user, 'report') ? g : { ...g, budget: null }));
}
api('GET', '/api/programs', 'view', programs);

export function people_rows(c, where, ...a) {
  let ref;
  const out = c.all(
    `SELECT p.*, u.name AS mentor, j.name AS project, (SELECT COUNT(*) FROM attendance a WHERE a.person_id=p.id) AS meets,
        (SELECT SUM(present) FROM attendance a WHERE a.person_id=p.id) AS present,
        (SELECT MAX(m.start) FROM attendance a JOIN meets m ON m.id=a.meet_id WHERE a.person_id=p.id AND a.present=1) AS last_seen
        FROM people p LEFT JOIN users u ON u.id=p.mentor_id LEFT JOIN projects j ON j.id=p.project_id ${where} ORDER BY p.status='dropped', p.name COLLATE NOCASE`,
    ...list(a),
  );
  for (const p of list(out)) {
    if (!can(c.user, 'program.edit') && p.mentor_id !== c.user.id) {
      p.contact = '';
      if (c.user.role === 'intern') {
        p.goal = '';
      }
    }
    ref = maxOf([p.last_seen, p.last_touch, p.joined].filter(x => yes(x)));
    p.quiet = Math.floor((Day.today() - Day.parse(ref.slice(0, 10))) / DAY);
    p.stalled = ['enrolled', 'active'].includes(p.status) && p.quiet >= 21;
  }
  return out;
}

export function meet_rows(c, where, ...a) {
  return c.all(
    `SELECT m.*, g.name AS program, u.name AS trainer, k.name AS kit, (SELECT COUNT(*) FROM attendance a WHERE a.meet_id=m.id AND a.present=1) AS came,
        (SELECT COUNT(*) FROM attendance a WHERE a.meet_id=m.id) AS marked FROM meets m JOIN programs g ON g.id=m.program_id LEFT JOIN users u ON u.id=m.trainer_id LEFT JOIN kits k ON k.id=m.kit_id ${where}`,
    ...list(a),
  );
}

export function program(c, id) {
  const g = c.get('programs', id, 'program');
  g.owner = c.val('SELECT name FROM users WHERE id=?', g.owner_id);
  g.people = people_rows(c, 'WHERE p.program_id=?', id);
  g.meets = meet_rows(c, 'WHERE m.program_id=? ORDER BY m.start DESC LIMIT 200', id);
  return enrich(c, g);
}
api('GET', '/api/programs/{id}', 'view', program);

function dates(d) {
  if (d.start && d.end && d.end < d.start) bad('The end date is before the start.', { field: 'end' });
}

export function program_add(c) {
  const data = collect(c, PROGRAM, false);
  const plan = c.pick('template', ['', ...Object.keys(TEMPLATES)], '');
  const copy = c.ref('copy_from', 'programs', 'program');
  data.owner_id ||= c.user.id;
  if (!has(c.body, 'kind') && (plan || copy)) data.kind = plan ? TEMPLATES[plan].kind : c.val('SELECT kind FROM programs WHERE id=?', copy);
  if (plan || copy) {
    data.start ||= db.today();
    const old = copy ? c.get('programs', copy, 'program') : null;
    const days = plan ? TEMPLATES[plan].weeks * 7 - 1 : old.start && old.end ? Math.floor((Day.parse(old.end) - Day.parse(old.start)) / DAY) : null;
    if (days !== null) data.end ||= Day.parse(data.start).plus(span.days(days)).iso();
  }
  dates(data);
  const id_ = c.insert('programs', { code: db.next_code(c, 'programs', 'PGM', 3), created: db.now(), ...data });
  if (copy) from_program(c, id_, copy, data.start);
  else if (plan) from_template(c, id_, plan, data.start);
  c.log('created', 'program', id_, `Created program ${data.name}`);
  c.notify([data.owner_id], `You're running a new program: ${data.name}`, `/programs/${id_}`);
  return program(c, id_);
}
api('POST', '/api/programs', 'program.edit', program_add);

export function program_edit(c, id) {
  const old = c.get('programs', id, 'program');
  const data = collect(c, PROGRAM, true);
  dates({ ...old, ...data });
  c.update('programs', id, data);
  if (data.owner_id && data.owner_id !== old.owner_id) c.notify([data.owner_id], `You're now running ${old.name}`, `/programs/${id}`);
  c.log('changed', 'program', id, `Edited program ${old.name}`);
  return program(c, id);
}
api('PATCH', '/api/programs/{id}', 'program.edit', program_edit);

export const PERSON = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  grp: c => c.text('grp', 'Group', { max: 60 }),
  contact: c => c.text('contact', undefined, { max: 120 }),
  status: c => c.pick('status', ['enquiry', 'enrolled', 'active', 'completed', 'dropped'], 'enquiry'),
  mentor_id: c => c.ref('mentor_id', 'users', 'mentor'),
  project_id: c => c.ref('project_id', 'projects', 'project'),
  goal: c => c.text('goal', undefined, { max: 1000 }),
};

export function person_add(c, id) {
  const g = c.get('programs', id, 'program');
  const data = collect(c, PERSON, false);
  const taken = c.val("SELECT COUNT(*) FROM people WHERE program_id=? AND status IN('enrolled','active')", id);
  if (g.seats && ['enrolled', 'active'].includes(data.status) && taken >= g.seats) {
    throw new ApiError(409, `All ${g.seats} seats are taken. Add them as an enquiry instead.`);
  }
  const pid = c.insert('people', { program_id: id, joined: db.today(), ...data });
  c.log('created', 'person', pid, `${g.name}: added ${data.name}`);
  c.notify([data.mentor_id], `You're mentoring ${data.name}`, `/programs/${id}`);
  return { id: pid };
}
api('POST', '/api/programs/{id}/people', 'program.run', person_add);

export function person_edit(c, id) {
  const p = c.get('people', id, 'person');
  if (c.flag('remove')) {
    c.need('program.edit');
    c.run('DELETE FROM people WHERE id=?', id);
    c.run("DELETE FROM notes WHERE entity='person' AND entity_id=?", id);
    c.log('removed', 'person', id, 'Removed a learner record');
    return { ok: true };
  }
  const data = collect(c, PERSON, true);
  const to = has(c.body, 'program_id') ? c.ref('program_id', 'programs', 'program', true) : p.program_id;
  if (to !== p.program_id) {
    if (c.val('SELECT 1 FROM attendance WHERE person_id=? LIMIT 1', id)) throw new ApiError(409, `${p.name} has attendance in this program. Add them to the other one as a new person instead.`);
    const g = c.get('programs', to, 'program');
    const taken = c.val("SELECT COUNT(*) FROM people WHERE program_id=? AND status IN('enrolled','active')", to);
    if (g.seats && ['enrolled', 'active'].includes(data.status ?? p.status) && taken >= g.seats) throw new ApiError(409, `All ${g.seats} seats in ${g.name} are taken.`);
    data.program_id = to;
  }
  c.update('people', id, { last_touch: db.now(), ...data });
  if (yes(data.mentor_id ?? null) && data.mentor_id !== p.mentor_id) {
    c.notify([data.mentor_id], `You're mentoring ${p.name}`, `/programs/${p.program_id}`);
  }
  c.log(
    'changed',
    'person',
    id,
    `${p.name}: ` +
      list(data)
        .filter(k => data[k] !== p[k])
        .join(', '),
  );
  return { ok: true };
}
api('PATCH', '/api/people/{id}', 'program.run', person_edit);

export function person(c, id) {
  const r = people_rows(c, 'WHERE p.id=?', id);
  if (!yes(r)) {
    throw new ApiError(404, 'That person no longer exists.');
  }
  const p = r[0];
  p.history = c.all(
    'SELECT m.id,m.title,m.start,a.present FROM attendance a JOIN meets m ON m.id=a.meet_id WHERE a.person_id=? ORDER BY m.start DESC',
    id,
  );
  return p;
}
api('GET', '/api/people/{id}', 'program.run', person);

/** Suggest mentors: shared words between goal and skills, then lightest load. */
export function mentor_match(c, id) {
  let skills, load, hits;
  const goal = new Set(list(splitWords((c.query.goal ?? '').toLowerCase().replaceAll(',', ' '))).filter(w => len(w) > 2));
  const out = [];
  for (const u of c.all('SELECT id,name,role,skills FROM users WHERE active=1')) {
    skills = new Set(list(splitWords(u.skills.toLowerCase().replaceAll(',', ' '))).filter(w => len(w) > 2));
    load = c.val("SELECT COUNT(*) FROM people WHERE mentor_id=? AND status IN('enrolled','active')", u.id);
    hits = sorted(list(goal).filter(x => skills.has(x)));
    out.push({ id: u.id, name: u.name, load, match: hits, score: len(hits) * 3 - load });
  }
  return sorted(list(out), x => -x.score);
}
api('GET', '/api/programs/{id}/match', 'program.run', mentor_match);

export const MEET = {
  title: c => c.text('title', 'Title', { required: true, max: 160 }),
  start: c => c.when('start', 'Start'),
  minutes: c => c.num('minutes', undefined, { min: 5, max: 1440, default: 60, whole: true }),
  trainer_id: c => c.ref('trainer_id', 'users', 'trainer'),
  place: c => c.text('place', undefined, { max: 80 }),
  kit_id: c => c.ref('kit_id', 'kits', 'kit'),
  kit_times: c => c.num('kit_times', undefined, { min: 1, max: 1000, default: 1, whole: true }),
  plan: c => c.text('plan', undefined, { max: 4000 }),
  notes: c => c.text('notes', undefined, { max: 4000 }),
  status: c => c.pick('status', ['planned', 'done', 'cancelled'], 'planned'),
};

export function meet_add(c, id) {
  c.get('programs', id, 'program');
  const data = collect(c, MEET, false);
  const times = c.num('repeat', 'Repeat', { min: 1, max: 52, default: 1, whole: true });
  const first = Stamp.parse(data.start);
  const ids = [];
  for (const n of range(times)) {
    data.start = first.plus(span.weeks(n)).iso('minutes');
    ids.push(c.insert('meets', { program_id: id, ...data }));
  }
  c.log('created', 'meet', ids[0], `Planned ${data.title}` + (times > 1 ? ` × ${times} weeks` : ''));
  c.notify([data.trainer_id], `You're running ${data.title}`, `/programs/${id}`);
  return { id: ids[0], count: len(ids) };
}
api('POST', '/api/programs/{id}/meets', 'program.run', meet_add);

export function meets(c) {
  const a = (c.query.from ?? null) || db.today();
  const z = (c.query.to ?? null) || Day.today().plus(span.days(14)).iso();
  return meet_rows(c, "WHERE m.start>=? AND m.start<=? AND m.status<>'cancelled' ORDER BY m.start", a, z + 'T23:59');
}
api('GET', '/api/meets', 'view', meets);

export function meet(c, id) {
  let k;
  const r = meet_rows(c, 'WHERE m.id=?', id);
  if (!yes(r)) {
    throw new ApiError(404, 'That session no longer exists.');
  }
  const m = r[0];
  m.people = c.all(
    `SELECT p.id, p.name, p.grp, p.status, a.present FROM people p LEFT JOIN attendance a ON a.person_id=p.id AND a.meet_id=?
        WHERE p.program_id=? AND (p.status IN('enrolled','active') OR a.present IS NOT NULL) ORDER BY p.name COLLATE NOCASE`,
    id,
    m.program_id,
  );
  if (m.kit_id) {
    k = kit_state(c, c.get('kits', m.kit_id, 'kit'));
    m.kit_ready = { makes: k.makes, limit: k.limit, unknown: k.unknown, need: m.kit_times };
  }
  return m;
}
api('GET', '/api/meets/{id}', 'view', meet);

export function meet_edit(c, id) {
  const m = c.get('meets', id, 'session');
  c.update('meets', id, collect(c, MEET, true));
  c.log('changed', 'meet', id, `Session ${m.title} updated`);
  return meet(c, id);
}
api('PATCH', '/api/meets/{id}', 'program.run', meet_edit);

export function attendance(c, id) {
  const m = c.get('meets', id, 'session');
  if (c.user.role === 'intern' && m.trainer_id !== c.user.id) {
    throw new ApiError(403, "Only this session's trainer can take attendance.");
  }
  const marks = c.body.marks ?? null;
  if (!isDict(marks) || len(marks) > 2000) {
    bad('Nothing to save.');
  }
  for (const [pid, present] of Object.entries(marks)) {
    if (!isDigits(str(pid)) || !c.val('SELECT 1 FROM people WHERE id=? AND program_id=?', int(pid), m.program_id)) {
      bad("Someone on this list isn't in the program.");
    }
    c.run(
      'INSERT INTO attendance VALUES(?,?,?) ON CONFLICT(meet_id,person_id) DO UPDATE SET present=excluded.present',
      id,
      int(pid),
      yes(present) ? 1 : 0,
    );
    if (yes(present)) {
      c.run("UPDATE people SET status='active' WHERE id=? AND status='enrolled'", int(pid));
    }
  }
  c.update('meets', id, { status: 'done', ...(has(c.body, 'notes') ? { notes: c.text('notes', undefined, { max: 4000 }) } : {}) });
  c.log(
    'attendance',
    'meet',
    id,
    `${m.title}: ${sum(
      Object.values(marks)
        .filter(v => yes(v))
        .map(v => 1),
    )} of ${len(marks)} came`,
  );
  return meet(c, id);
}
api('POST', '/api/meets/{id}/attendance', 'view', attendance);

// ------------------------------------------------------------------- ventures
export const STAGES = [
  { key: 'prospect', name: 'Prospect', days: 14, gate: 'Idea captured with a named contact' },
  { key: 'explore', name: 'Explore', days: 28, gate: 'Clear problem and someone who owns it' },
  { key: 'prototype', name: 'Prototype', days: 56, gate: 'Score of 70 or more' },
  { key: 'ready', name: 'Incubation ready', days: null, gate: 'Working prototype tested with real users' },
];

export const CRITERIA = [
  { key: 'problem', name: 'Problem is real', weight: 25, evidence: 'Talks with at least 5 likely users' },
  { key: 'team', name: 'Team commitment', weight: 20, evidence: 'Weekly hours and an owner' },
  { key: 'feasible', name: 'Technically feasible', weight: 20, evidence: 'Sketch, block diagram or rough demo' },
  { key: 'lab', name: 'Buildable in our lab', weight: 20, evidence: 'Parts list checked against stock and machines' },
  { key: 'impact', name: 'Impact and potential', weight: 15, evidence: 'Who benefits, and how many' },
];

export const ORDER = ['prospect', 'explore', 'prototype', 'ready'];

export function venture_view(c, v) {
  let r;
  const rs = Object.fromEntries(
    c.all('SELECT r.*, u.name AS who FROM ratings r LEFT JOIN users u ON u.id=r.user_id WHERE venture_id=?', v.id).map(r => [r.criterion, r]),
  );
  v.ratings = rs;
  v.scored = len(rs);
  v.score = yes(rs)
    ? round(
        sum(
          list(CRITERIA)
            .filter(k => has(rs, k.key))
            .map(k => (k.weight * rs[k.key].rating) / 5),
        ),
        1,
      )
    : null;
  const full = len(rs) === len(CRITERIA);
  v.days_in = Math.floor((Day.today() - Day.parse(v.entered.slice(0, 10))) / DAY);
  const limit =
    list(STAGES)
      .filter(s => s.key === v.stage)
      .map(s => s.days)[0] ?? null;
  v.over = !!(yes(limit) && v.days_in > limit);
  const gaps = [];
  if (!v.contact) {
    gaps.push('No named contact');
  }
  if (len(v.problem) < 30) {
    gaps.push("The problem isn't described yet");
  }
  if (!v.owner_id) {
    gaps.push('Nobody on our side owns it');
  }
  for (const k of list(CRITERIA)) {
    r = rs[k.key] ?? null;
    if (!yes(r)) {
      gaps.push(`Not rated: ${k.name.toLowerCase()}`);
    } else if (!yes(r.evidence.trim())) {
      gaps.push(`No evidence for: ${k.name.toLowerCase()}`);
    }
  }
  v.gaps = gaps;
  if (v.hold) {
    [v.advice, v.verdict] = [`On hold for safety: ${v.hold}`, 'hold'];
  } else if (!yes(full)) {
    [v.advice, v.verdict] = [`Rate ${len(CRITERIA) - len(rs)} more to get a recommendation`, 'incomplete'];
  } else if (v.score >= 70) {
    [v.advice, v.verdict] = ['Strong enough to advance', 'advance'];
  } else if (v.score >= 50) {
    [v.advice, v.verdict] = ['Revisit in 4 weeks with the gaps closed', 'revisit'];
  } else {
    [v.advice, v.verdict] = ['Park it, and record why', 'park'];
  }
  const nxt = has(ORDER.slice(0, -1), v.stage) ? ORDER[ORDER.indexOf(v.stage) + 1] : null;
  v.next = nxt;
  const need = [];
  if (nxt === 'explore' && !v.contact) {
    need.push('a named contact');
  }
  if (nxt === 'prototype') {
    if (len(v.problem) < 30) {
      need.push('a clear problem');
    }
    if (!v.owner_id) {
      need.push('an owner');
    }
    if (!yes(full) || v.score < 70) {
      need.push('a score of 70 or more');
    }
  }
  if (nxt === 'ready' && !c.val("SELECT 1 FROM projects WHERE venture_id=? AND status IN('active','done')", v.id)) {
    need.push('a prototype project linked to it');
  }
  if (v.hold) {
    need.push('the safety hold cleared');
  }
  v.need = need;
  return v;
}

export function ventures(c) {
  return {
    stages: STAGES,
    criteria: CRITERIA,
    list: c
      .all('SELECT v.*, u.name AS owner FROM ventures v LEFT JOIN users u ON u.id=v.owner_id ORDER BY v.entered DESC')
      .map(v => venture_view(c, v)),
  };
}
api('GET', '/api/ventures', 'venture.view', ventures);

export function venture(c, id) {
  const v = c.one('SELECT v.*, u.name AS owner FROM ventures v LEFT JOIN users u ON u.id=v.owner_id WHERE v.id=?', id);
  if (!yes(v)) {
    throw new ApiError(404, 'That idea no longer exists.');
  }
  venture_view(c, v);
  v.history = c.all('SELECT s.*, u.name AS who FROM stage_log s LEFT JOIN users u ON u.id=s.user_id WHERE venture_id=? ORDER BY s.id DESC', id);
  v.projects = project_rows(c, 'WHERE p.venture_id=?', id);
  [v.stages, v.criteria] = [STAGES, CRITERIA];
  return v;
}
api('GET', '/api/ventures/{id}', 'venture.view', venture);

export const VENTURE = {
  name: c => c.text('name', 'Name', { required: true, max: 120 }),
  contact: c => c.text('contact', undefined, { max: 160 }),
  problem: c => c.text('problem', undefined, { max: 3000 }),
  solution: c => c.text('solution', undefined, { max: 3000 }),
  owner_id: c => c.ref('owner_id', 'users', 'owner'),
  program_id: c => c.ref('program_id', 'programs', 'program'),
  hold: c => c.text('hold', undefined, { max: 300 }),
  source: c => c.text('source', undefined, { max: 120 }),
  revisit: c => c.date('revisit'),
};

export function venture_add(c) {
  const data = collect(c, VENTURE, false);
  const id_ = c.insert('ventures', { code: db.next_code(c, 'ventures', 'VEN', 3), entered: db.now(), created: db.now(), ...data });
  c.insert('stage_log', { venture_id: id_, ts: db.now(), user_id: c.user.id, from_stage: '', to_stage: 'prospect', reason: 'Captured' });
  c.log('created', 'venture', id_, `New idea: ${data.name}`);
  return venture(c, id_);
}
api('POST', '/api/ventures', 'venture.edit', venture_add);

export function venture_edit(c, id) {
  const old = c.get('ventures', id, 'idea');
  const data = collect(c, VENTURE, true);
  if (has(data, 'hold') && old.hold && !data.hold) {
    c.need('venture.decide');
  }
  c.update('ventures', id, data);
  c.log(
    'changed',
    'venture',
    id,
    `${old.name}: ` +
      list(data)
        .filter(k => data[k] !== old[k])
        .join(', '),
  );
  return venture(c, id);
}
api('PATCH', '/api/ventures/{id}', 'venture.edit', venture_edit);

export function venture_rate(c, id) {
  const v = c.get('ventures', id, 'idea');
  const k = c.pick(
    'criterion',
    list(CRITERIA).map(x => x.key),
  );
  const r = c.num('rating', 'Rating', { required: true, min: 1, max: 5, whole: true });
  const ev = c.text('evidence', undefined, { max: 2000 });
  c.run(
    'INSERT INTO ratings VALUES(?,?,?,?,?,?) ON CONFLICT(venture_id,criterion) DO UPDATE SET rating=excluded.rating,evidence=excluded.evidence,user_id=excluded.user_id,ts=excluded.ts',
    id,
    k,
    r,
    ev,
    c.user.id,
    db.now(),
  );
  c.log('rated', 'venture', id, `${v.name}: ${k} = ${r}/5`);
  return venture(c, id);
}
api('POST', '/api/ventures/{id}/rate', 'venture.edit', venture_rate);

export function venture_stage(c, id) {
  const v = venture(c, id);
  const to = c.pick('to', [...list(ORDER), ...['parked']], undefined, 'stage');
  const why = c.text('reason', 'Reason', { max: 1000 });
  if (to === v.stage) {
    bad("It's already there.");
  }
  if (v.hold && to !== 'parked') {
    bad('Clear the safety hold first.');
  }
  const ahead = to !== 'parked' && v.stage !== 'parked' && ORDER.indexOf(to) > ORDER.indexOf(v.stage);
  if (yes(ahead) && yes(v.need) && !yes(why)) {
    throw new ApiError(409, 'This gate still needs ' + list(v.need).join(' and ') + '. Give a reason to move it anyway.', { needs_reason: true });
  }
  if (to === 'parked' && !yes(why)) {
    bad("Record why it's parked.", { field: 'reason' });
  }
  if (yes(ahead) && to === 'ready' && c.user.role !== 'lead') {
    throw new ApiError(403, 'The lead makes the final incubation call.');
  }
  c.update('ventures', id, { stage: to, entered: db.now(), revisit: c.date('revisit') });
  c.insert('stage_log', { venture_id: id, ts: db.now(), user_id: c.user.id, from_stage: v.stage, to_stage: to, score: v.score, reason: why });
  c.log('stage', 'venture', id, `${v.name}: ${v.stage} → ${to}` + (yes(why) ? ` (${why})` : ''));
  c.notify([v.owner_id], `${v.name} moved to ${to}`, `/ventures/${id}`);
  return venture(c, id);
}
api('POST', '/api/ventures/{id}/stage', 'venture.decide', venture_stage);
