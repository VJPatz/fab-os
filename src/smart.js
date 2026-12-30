// Everything that looks clever and is only rules: today's brief, checks, search, reports.
import { risk_rows } from './programs.js';
import * as db from './db.js';
import { api, bad, can, fmt } from './core.js';
import { yes, len, list, has, str, round, sum, maxOf, range, sorted, splitWords, cap, sub, findAll, DAY, span, Stamp, Day } from './util.js';
import { checklists } from './library.js';
import { booking_rows, due_plans, free_slots, list_machines, nice } from './machines.js';
import { item_state, kit_state, list_items, open_loans, reorder } from './stock.js';
import { meet_rows, people_rows, project, project_rows, task_rows, venture_view } from './work.js';

// ---------------------------------------------------------------------- today
export function today(c) {
  let others, od, k, quiet, waiting, fresh, over;
  const [t, end] = [db.today(), db.today() + 'T23:59'];
  const [staff, admin] = [can(c.user, 'report'), can(c.user, 'item.edit')];
  const loans = open_loans(c);
  const late = list(loans).filter(ln => ln.late > 0);
  const tickets =
    c.all(`SELECT t.id,t.code,t.title,t.severity,t.status,t.machine_id,m.name AS machine FROM tickets t LEFT JOIN machines m ON m.id=t.machine_id WHERE t.status<>'closed'
        ORDER BY CASE t.severity WHEN 'safety' THEN 0 WHEN 'stops-work' THEN 1 ELSE 2 END, t.id DESC`);
  const care = due_plans(c);
  const buy = reorder(c);
  const projects = project_rows(c, "WHERE p.status='active'");
  const risky = list(projects).filter(p => ['risk', 'watch'].includes(p.health.state));
  const alerts = [];
  const alert = (level, text, link, why = '') => {
    // the home page shows what programs need first, and keeps lab matters in their own place
    alerts.push({ level, text, link, why, area: /^\/(machines|tickets|stock|buying|me)/.test(link) ? 'lab' : 'program' });
  };
  for (const k of list(tickets)) {
    if (k.severity === 'safety') {
      alert('danger', `Safety: ${k.title}`, k.machine_id ? `/machines/${k.machine_id}` : '/tickets', k.machine || '');
    }
  }
  const told = new Set(
    list(tickets)
      .filter(k => k.severity === 'safety')
      .map(k => k.machine_id),
  );
  for (const m of list_machines(c, "WHERE m.status='down'")) {
    if (!has(told, m.id)) {
      alert('danger', `${m.name} is down`, `/machines/${m.id}`);
    }
  }
  const mine_late = list(late).filter(ln => ln.user_id === c.user.id);
  if (yes(mine_late)) {
    alert(
      'warn',
      `You have ${len(mine_late)} overdue return${len(mine_late) > 1 ? 's' : ''}`,
      '/me',
      list(mine_late.slice(0, 3))
        .map(ln => ln.item)
        .join(', '),
    );
  }
  if (yes(staff)) {
    others = list(late).filter(ln => ln.user_id !== c.user.id);
    if (yes(others)) {
      alert(
        'warn',
        `${len(others)} overdue loan${len(others) > 1 ? 's' : ''} across the team`,
        '/stock/loans',
        list(others.slice(0, 3))
          .map(ln => `${splitWords(ln.who)[0]}: ${ln.item}`)
          .join(', '),
      );
    }
    od = list(care).filter(p => p.state === 'overdue');
    if (yes(od)) {
      alert(
        'warn',
        `${len(od)} maintenance job${len(od) > 1 ? 's' : ''} overdue`,
        '/machines/care',
        list(od.slice(0, 2))
          .map(p => `${p.machine}: ${p.title}`)
          .join(', '),
      );
    }
    for (const p of list(projects)) {
      if (p.health.state === 'risk') {
        alert('warn', `${p.name} is at risk`, `/projects/${p.id}`, list(p.health.why.slice(0, 3)).join('; '));
      }
    }
    for (const m of meet_rows(
      c,
      "WHERE m.start>=? AND m.start<=? AND m.status='planned' AND m.kit_id IS NOT NULL ORDER BY m.start",
      t,
      Day.today().plus(span.days(3)).iso() + 'T23:59',
    )) {
      k = kit_state(c, c.one('SELECT * FROM kits WHERE id=?', m.kit_id));
      if (k.makes != null && k.makes < m.kit_times) {
        alert('warn', `${m.title} needs ${m.kit_times} kits, parts for ${k.makes}`, `/programs/${m.program_id}`, `Short on ${k.limit}`);
      }
    }
    quiet = people_rows(c, "WHERE p.status IN('enrolled','active')").filter(p => p.stalled && (yes(admin) || p.mentor_id === c.user.id));
    if (yes(quiet)) {
      alert(
        'info',
        `${len(quiet)} learner${len(quiet) > 1 ? 's' : ''} quiet for 3 weeks or more`,
        '/programs',
        list(quiet.slice(0, 3))
          .map(p => p.name)
          .join(', '),
      );
    }
  }
  if (yes(staff)) {
    for (const r of risk_rows(c, "WHERE r.owner_id=? AND r.closed_at IS NULL AND r.due<=? AND g.status<>'closed'", c.user.id, t)) {
      alert('action', `${r.kind === 'decision' ? 'Decide' : 'Review'}: ${r.title}`, `/programs/${r.program_id}/risks`, r.program);
    }
  }
  if (yes(admin)) {
    waiting = c.all("SELECT id,code,title FROM reqs WHERE status='submitted'");
    if (yes(waiting) && c.user.role === 'lead') {
      alert(
        'action',
        `${len(waiting)} purchase request${len(waiting) > 1 ? 's' : ''} waiting for you`,
        '/buying',
        list(waiting.slice(0, 3))
          .map(w => w.title)
          .join(', '),
      );
    }
    fresh = list(buy).filter(b => !yes(b.on_order));
    if (yes(fresh)) {
      alert(
        'info',
        `${len(fresh)} item${len(fresh) > 1 ? 's' : ''} to reorder`,
        '/buying',
        list(fresh.slice(0, 3))
          .map(b => b.name)
          .join(', '),
      );
    }
    over = c
      .all("SELECT * FROM ventures WHERE stage<>'parked'")
      .map(v => venture_view(c, { ...v }))
      .filter(v => v.over);
    if (yes(over)) {
      alert(
        'info',
        `${len(over)} idea${len(over) > 1 ? 's' : ''} past the stage time limit`,
        '/ventures',
        list(over.slice(0, 3))
          .map(v => v.name)
          .join(', '),
      );
    }
  }
  const unread_pages = c.all(
    'SELECT a.id,a.title FROM articles a LEFT JOIN reads r ON r.article_id=a.id AND r.user_id=? WHERE a.active=1 AND a.must_read=1 AND COALESCE(r.version,0)<a.version',
    c.user.id,
  );
  for (const a of list(unread_pages)) {
    alert('action', `Please read: ${a.title}`, `/library/${a.id}`);
  }
  return {
    alerts,
    tasks: task_rows(c, "WHERE t.assignee_id=? AND t.status<>'done'", c.user.id).slice(0, 12),
    bookings: booking_rows(c, 'AND b.status=\'booked\' AND b."end">=? AND b.start<=?', db.now().slice(0, 16), end),
    meets: meet_rows(c, "WHERE m.start>=? AND m.start<=? AND m.status<>'cancelled' ORDER BY m.start", t, end),
    loans: list(loans).filter(ln => ln.user_id === c.user.id),
    checklists: list(checklists(c))
      .filter(x => x.cadence !== 'as-needed')
      .map(x => Object.fromEntries(['id', 'title', 'cadence', 'steps', 'ticks', 'done_at', 'who'].map(k => [k, x[k]]))),
    projects: list([...list(risky), ...list(projects).filter(p => !has(risky, p))].slice(0, 6)).map(p => ({
      id: p.id,
      name: p.name,
      health: p.health,
      due: p.due,
      tasks: p.tasks,
      tasks_done: p.tasks_done,
    })),
    handover: c.all(
      "SELECT n.*, u.name AS who FROM notes n LEFT JOIN users u ON u.id=n.user_id WHERE entity='lab' AND kind='handover' ORDER BY n.id DESC LIMIT 3",
    ),
    numbers: {
      items: c.val("SELECT COUNT(*) FROM items WHERE status='active'"),
      machines_ok: c.val("SELECT COUNT(*) FROM machines WHERE status='ok'"),
      machines: c.val("SELECT COUNT(*) FROM machines WHERE status<>'retired'"),
      out: len(loans),
      late: len(late),
      projects: len(projects),
      learners: c.val("SELECT COUNT(*) FROM people WHERE status IN('enrolled','active')"),
      tickets: len(tickets),
    },
  };
}
api('GET', '/api/today', 'view', today);

// --------------------------------------------------------------------- search
export function words(s) {
  return findAll(/[a-z0-9.]+/, s.toLowerCase());
}

export function stem(w) {
  if (len(w) > 4 && w.endsWith('ies')) {
    return w.slice(0, -3) + 'y';
  }
  if (len(w) > 4 && ['ches', 'shes', 'sses', 'xes'].some(x => w.endsWith(x))) {
    return w.slice(0, -2);
  }
  return len(w) > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
}

export class Matcher {
  constructor(entries) {
    let freq, nw, ew;
    [this.rows, freq] = [[], {}];
    for (const [id_, name, extra] of list(entries)) {
      nw = words(name).map(w => stem(w));
      ew = words(extra || '').map(w => stem(w));
      this.rows.push([id_, name, nw, ew]);
      for (const w of new Set([...nw, ...ew])) {
        freq[w] = (freq[w] ?? 0) + 1;
      }
    }
    this.freq = freq;
  }

  weight(w) {
    return 1 / (1 + 0.35 * (this.freq[w] ?? 0) ** 0.5) + (/\d/.test(w) ? 0.15 : 0);
  }

  find(text, limit = 8, floor = 0.5) {
    const q = words(text).map(w => stem(w));
    if (!yes(q)) {
      return [];
    }
    const tries = [
      ...[q],
      ...range(len(q) - 1)
        .filter(k => has(this.freq, q[k] + q[k + 1]))
        .map(k => [...list([...list(q.slice(0, k)), ...[q[k] + q[k + 1]]]), ...list(q.slice(k + 2))]),
    ];
    const best = {};
    for (const t of list(tries)) {
      for (const hit of list(this._score(t, floor))) {
        if (hit[0] > (best[hit[1]] ?? [0])[0]) {
          best[hit[1]] = hit;
        }
      }
    }
    return sorted(Object.values(best), x => [-x[0], len(x[2]), x[2]]).slice(0, limit);
  }

  _score(q, floor) {
    let have, total, got, wt, best, score, covered;
    const [joined, out] = [list(q).join(''), []];
    for (const [id_, name, nw, ew] of list(this.rows)) {
      have = [...nw, ...ew];
      total = got = 0;
      for (const w of list(q)) {
        wt = this.weight(w);
        total += wt;
        best = maxOf(
          list(have).map(h => close(w, h)),
          0,
        );
        got += wt * best;
      }
      if (!yes(have)) {
        continue;
      }
      score = got / total;
      if (list(nw).join('') === joined || list(ew).join('') === joined) {
        score = 1.2;
      } else if (score > 0) {
        covered =
          sum(
            list(nw)
              .filter(h => list(q).some(w => close(w, h) >= 0.85))
              .map(h => 1),
          ) / Math.max(1, len(nw));
        score = score * 0.82 + covered * 0.18;
      }
      if (score >= floor) {
        out.push([round(score, 3), id_, name]);
      }
    }
    return out;
  }
}

export function matcher(c, table) {
  if (table === 'items') {
    return new Matcher(c.all("SELECT id,name,aliases,code FROM items WHERE status='active'").map(r => [r.id, r.name, `${r.aliases} ${r.code}`]));
  }
  if (table === 'machines') {
    return new Matcher(
      c.all("SELECT id,name,aliases,model,code FROM machines WHERE status<>'retired'").map(r => [r.id, r.name, `${r.aliases} ${r.model} ${r.code}`]),
    );
  }
  if (table === 'users') {
    return new Matcher(c.all('SELECT id,name,username FROM users WHERE active=1').map(r => [r.id, r.name, r.username]));
  }
  if (table === 'ventures') {
    return new Matcher(c.all('SELECT id,name,code FROM ventures').map(r => [r.id, r.name, r.code]));
  }
  if (table === 'projects') {
    return new Matcher(c.all("SELECT id,name,tags,code FROM projects WHERE status<>'archived'").map(r => [r.id, r.name, `${r.tags} ${r.code}`]));
  }
  if (['kits', 'programs'].includes(table)) {
    return new Matcher(c.all(`SELECT id,name,code FROM ${table}`).map(r => [r.id, r.name, r.code]));
  }
  throw new Error(table);
}

export const SEARCH = [
  ['programs', 'Programs', '/programs/', "SELECT id,code||' · '||status AS sub FROM programs WHERE id=?"],
  ['items', 'Items', '/items/', 'SELECT i.id,i.code AS sub FROM items i WHERE id=?'],
  ['machines', 'Machines', '/machines/', "SELECT id,code||' · '||status AS sub FROM machines WHERE id=?"],
  ['projects', 'Projects', '/projects/', "SELECT id,code||' · '||status AS sub FROM projects WHERE id=?"],
  ['kits', 'Kits', '/kits/', 'SELECT id,audience AS sub FROM kits WHERE id=?'],
  ['ventures', 'Ideas', '/ventures/', 'SELECT id,stage AS sub FROM ventures WHERE id=?'],
];

export function search_pages(c, text, limit = 6) {
  let tw, bw, s;
  const q = words(text)
    .filter(w => len(w) > 2)
    .map(w => stem(w));
  if (!yes(q)) {
    return [];
  }
  const out = [];
  for (const a of c.all('SELECT id,title,kind,tags,body FROM articles WHERE active=1')) {
    [tw, bw] = [words(a.title + ' ' + a.tags).map(w => stem(w)), new Set(words(a.body).map(w => stem(w)))];
    s =
      sum(
        list(q).map(
          w =>
            3 *
              maxOf(
                list(tw).map(h => close(w, h)),
                0,
              ) +
            (has(bw, w) ? 1 : 0),
        ),
      ) /
      (4 * len(q));
    if (s >= 0.24) {
      out.push([s, a]);
    }
  }
  return list(sorted(list(out), x => -x[0]).slice(0, limit)).map(([_, a]) => ({
    id: a.id,
    title: a.title,
    sub: { sop: 'Procedure', safety: 'Safety', guide: 'Guide', lesson: 'Lesson' }[a.kind],
    link: `/library/${a.id}`,
  }));
}

export function search_all(c) {
  let hits;
  const q = (c.query.q ?? '').trim().slice(0, 100);
  if (len(q) < 2) {
    return [];
  }
  const groups = [];
  for (const [table, label, link, sql] of list(SEARCH)) {
    if (table === 'ventures' && !can(c.user, 'venture.view')) {
      continue;
    }
    hits = [];
    for (const [_, id_, name] of list(matcher(c, table).find(q, 6, 0.52))) {
      hits.push({ id: id_, title: name, sub: c.one(sql, id_).sub, link: link + str(id_) });
    }
    if (yes(hits)) {
      groups.push({ group: label, hits });
    }
  }
  const like = c.all('SELECT id,name,zone FROM locations WHERE active=1 AND INSTR(LOWER(name),LOWER(?)) LIMIT 4', q);
  if (yes(like)) {
    groups.push({ group: 'Places', hits: list(like).map(r => ({ id: r.id, title: r.name, sub: r.zone, link: `/places/${r.id}` })) });
  }
  const pages = search_pages(c, q);
  if (yes(pages)) {
    groups.push({ group: 'Library', hits: pages });
  }
  const people = list(matcher(c, 'users').find(q, 4, 0.6)).map(([_, i, n]) => ({ id: i, title: n, sub: 'Team', link: '/team' }));
  if (yes(people)) {
    groups.push({ group: 'People', hits: people });
  }
  return groups;
}
api('GET', '/api/search', 'view', search_all);

// ------------------------------------------------------------- project checks
/** 'Is this ready?' Every check says what it looked at and what to do next. */
export function ready(c, id) {
  let loose, days, left, done, pace;
  const p = project(c, id);
  const checks = [];
  const add = (ok, title, detail, link = '', action = null) => {
    checks.push({ ok, title, detail, link, action });
  };
  const bom = p.bom;
  const short = list(bom).filter(b => b.short > 0);
  const unsure = list(bom).filter(b => b.state === 'uncounted');
  if (!yes(bom)) {
    add(null, 'Parts', "No parts list yet, so stock can't be checked");
  } else if (yes(short)) {
    add(
      false,
      'Parts',
      'Short: ' +
        list(short.slice(0, 6))
          .map(b => `${fmt(b.short)} × ${b.label}`)
          .join(', '),
      '',
      {
        type: 'request',
        label: 'Draft a purchase request',
        lines: list(short).map(b => ({ item_id: b.item_id, label: b.label, qty: b.short, cost: b.cost })),
      },
    );
  } else {
    loose = list(bom).filter(b => b.left > 0 && b.reserved < b.left);
    add(
      true,
      'Parts',
      'Everything is in stock' + (yes(loose) ? ', not reserved yet' : ' and set aside'),
      '',
      yes(loose) ? { type: 'reserve', label: 'Reserve the parts' } : null,
    );
  }
  if (yes(unsure)) {
    add(
      null,
      'Uncounted stock',
      'Go and look: ' +
        list(unsure.slice(0, 6))
          .map(b => b.label)
          .join(', '),
    );
  }
  const up = list(p.bookings).filter(b => b.status === 'booked' && b.end >= db.now().slice(0, 16));
  const down = list(up).filter(b => ['down', 'retired'].includes(b.mstatus));
  if (yes(down)) {
    add(false, 'Machines', sorted(list(new Set(list(down).map(b => b.machine)))).join(', ') + ' is down', `/machines/${down[0].machine_id}`);
  } else if (yes(up)) {
    add(
      true,
      'Machines',
      list(up.slice(0, 3))
        .map(b => `${b.machine} on ${nice(b.start)}`)
        .join(', '),
    );
  } else {
    add(null, 'Machines', 'Nothing booked');
  }
  const lates = list(p.task_list).filter(t => t.late);
  const blocked = list(p.task_list).filter(t => t.status === 'blocked');
  loose = list(p.task_list).filter(t => t.status !== 'done' && !yes(t.assignee_id));
  if (yes(lates) || yes(blocked)) {
    add(
      false,
      'Tasks',
      cap(
        [
          yes(lates)
            ? `overdue: ${list(lates.slice(0, 3))
                .map(t => t.title)
                .join(', ')}`
            : '',
          yes(blocked)
            ? `blocked: ${list(blocked.slice(0, 3))
                .map(t => t.title)
                .join(', ')}`
            : '',
        ]
          .filter(Boolean)
          .join('; '),
      ),
    );
  } else if (yes(loose)) {
    add(
      null,
      'Tasks',
      `${len(loose)} with nobody assigned: ` +
        list(loose.slice(0, 3))
          .map(t => t.title)
          .join(', '),
    );
  } else if (yes(p.task_list)) {
    add(true, 'Tasks', `${p.tasks_done} of ${p.tasks} done, none late`);
  } else {
    add(null, 'Tasks', 'No tasks yet');
  }
  if (p.due) {
    days = Math.floor((Day.parse(p.due) - Day.today()) / DAY);
    left = p.tasks - p.tasks_done;
    done = c.val('SELECT COUNT(*) FROM tasks WHERE project_id=? AND done_at>=?', id, Stamp.now().plus(-span.days(21)).iso());
    pace = done / 21;
    if (days < 0) {
      add(false, 'Date', `Due ${-days} days ago`);
    } else if (yes(left) && yes(pace) && left / pace > days) {
      add(false, 'Date', `${left} tasks left. At the recent pace that takes about ${round(left / pace)} days, and there are ${days}`);
    } else {
      add(true, 'Date', `Due in ${days} day${days !== 1 ? 's' : ''}`);
    }
  } else {
    add(null, 'Date', 'No due date set');
  }
  const bads = sum(
    list(checks)
      .filter(k => k.ok === false)
      .map(k => 1),
  );
  const unknown = sum(
    list(checks)
      .filter(k => k.ok == null)
      .map(k => 1),
  );
  const head = yes(bads) ? 'Not ready' : yes(unknown) ? 'Nearly ready' : 'Ready';
  return { project: { id: p.id, name: p.name }, verdict: head, checks, editable: p.editable };
}
api('GET', '/api/projects/{id}/ready', 'view', ready);

// --------------------------------------------------------------- data quality
/** Records that need a person's eye. Nothing is changed automatically. */
export function tidy(c) {
  const items = list_items(c, "WHERE i.status='active'");
  const [dup, by] = [[], {}];
  for (const r of list(items)) {
    (by[sorted(words(r.name).map(w => stem(w))).join(' ')] ??= []).push(r);
  }
  const slim = r => ({ id: r.id, name: r.name, code: r.code, qty: r.qty, places: r.places, flag: r.flag, ordered: r.ordered, unit: r.unit });
  for (const g of Object.values(by)) {
    if (len(g) > 1) {
      dup.push(list(g).map(x => slim(x)));
    }
  }
  return {
    duplicates: dup,
    flagged: list(items)
      .filter(r => yes(r.flag))
      .map(r => slim(r)),
    uncounted: list(items)
      .filter(r => r.qty == null || r.uncounted)
      .map(r => slim(r)),
    homeless: list(items)
      .filter(r => !r.places)
      .map(r => slim(r)),
    missing: list(items)
      .filter(r => yes(r.ordered) && r.qty != null && !r.uncounted && r.qty < r.ordered * 0.8)
      .map(r => slim(r)),
    no_level: sum(
      list(items)
        .filter(r => !r.min_qty && ['component', 'consumable'].includes(r.kind))
        .map(r => 1),
    ),
  };
}
api('GET', '/api/tidy', 'import', tidy);

/** Fold duplicates into one item. Stock, history, kits and projects follow. */
export function merge(c) {
  let t, total;
  const [keep, gone] = [
    c.get('items', c.num('keep', undefined, { required: true, whole: true }), 'item'),
    c.get('items', c.num('gone', undefined, { required: true, whole: true }), 'item'),
  ];
  if (keep.id === gone.id) {
    bad('Choose two different items.');
  }
  for (const s of c.all('SELECT * FROM stock WHERE item_id=?', gone.id)) {
    t = c.one('SELECT * FROM stock WHERE item_id=? AND location_id=? AND bin=?', keep.id, s.location_id, s.bin);
    if (yes(t)) {
      total = s.qty == null && t.qty == null ? null : (s.qty || 0) + (t.qty || 0);
      c.update('stock', t.id, { qty: total });
      c.run('DELETE FROM stock WHERE id=?', s.id);
    } else {
      c.update('stock', s.id, { item_id: keep.id });
    }
  }
  for (const b of c.all('SELECT * FROM bom WHERE item_id=?', gone.id)) {
    t = c.one('SELECT * FROM bom WHERE project_id=? AND item_id=?', b.project_id, keep.id);
    if (yes(t)) {
      c.update('bom', t.id, { qty: t.qty + b.qty, issued: t.issued + b.issued, reserved: t.reserved + b.reserved });
      c.run('DELETE FROM bom WHERE id=?', b.id);
    }
  }
  for (const table of ['moves', 'loans', 'bom', 'kit_lines', 'req_lines', 'tickets']) {
    c.run(`UPDATE ${table} SET item_id=? WHERE item_id=?`, keep.id, gone.id);
  }
  const extra = [keep.aliases, gone.name.toLowerCase() !== keep.name.toLowerCase() ? gone.name : '', gone.aliases].filter(x => yes(x)).join(' ');
  c.update('items', keep.id, {
    aliases: extra.slice(0, 400),
    ordered: (keep.ordered || 0) + (gone.ordered || 0) || null,
    notes: [keep.notes, gone.notes]
      .filter(x => yes(x))
      .join('\n')
      .slice(0, 4000),
  });
  c.update('items', gone.id, { status: 'retired', flag: `Merged into ${keep.code}` });
  c.log('merged', 'item', keep.id, `Merged ${gone.name} (${gone.code}) into ${keep.name} (${keep.code})`);
  return { ok: true };
}
api('POST', '/api/items/merge', 'import', merge);

// -------------------------------------------------------------------- reports
/** The weekly report, written from records. Any range works. */
export function report(c) {
  let end, start;
  try {
    end = Day.parse((c.query.to ?? null) || db.today());
    start = Day.parse((c.query.from ?? null) || end.plus(-span.days(6)).iso());
  } catch {
    bad("Those dates aren't valid.");
  }
  if (start > end) {
    bad('The start date is after the end date.');
  }
  const [a, z] = [start.iso(), end.iso() + 'T23:59:59'];
  const used = c.all(
    "SELECT i.id,i.name,-SUM(m.delta) AS qty,i.unit,ROUND(-SUM(m.delta)*COALESCE(i.cost,0),2) AS value FROM moves m JOIN items i ON i.id=m.item_id WHERE m.reason IN('use','kit') AND m.undone=0 AND m.ts BETWEEN ? AND ? GROUP BY i.id ORDER BY 3 DESC LIMIT 12",
    a,
    z,
  );
  const daily = Object.fromEntries(
    c
      .all(
        "SELECT SUBSTR(ts,1,10) d, COUNT(*) n FROM moves WHERE ts BETWEEN ? AND ? AND undone=0 AND reason NOT IN('opening','undo') GROUP BY d",
        a,
        z,
      )
      .map(r => [r.d, r.n]),
  );
  const count = Math.floor((end - start) / DAY) + 1;
  const days = range(Math.min(count, 92)).map(i => ({ day: start.plus(span.days(i)).iso(), n: daily[start.plus(span.days(i)).iso()] ?? 0 }));
  const projects = project_rows(c, "WHERE p.status='active'");
  return {
    from: a,
    to: end.iso(),
    days,
    used,
    projects: list(projects).map(p => ({
      id: p.id,
      name: p.name,
      owner: p.owner,
      health: p.health,
      tasks: p.tasks,
      tasks_done: p.tasks_done,
      due: p.due,
    })),
    done_tasks: c.all(
      'SELECT t.title,u.name AS who,p.name AS project FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN projects p ON p.id=t.project_id WHERE t.done_at BETWEEN ? AND ? ORDER BY t.done_at',
      a,
      z,
    ),
    finished: c.all(
      "SELECT p.id,p.name FROM audit a JOIN projects p ON p.id=a.entity_id WHERE a.entity='project' AND a.summary LIKE '%status → done%' AND a.ts BETWEEN ? AND ? AND p.status='done' GROUP BY p.id",
      a,
      z,
    ),
    blocked: task_rows(c, "WHERE t.status='blocked'"),
    tickets_opened: c.val('SELECT COUNT(*) FROM tickets WHERE created BETWEEN ? AND ?', a, z),
    tickets_closed: c.all(
      'SELECT t.title,t.fix,m.name AS machine FROM tickets t LEFT JOIN machines m ON m.id=t.machine_id WHERE t.closed BETWEEN ? AND ?',
      a,
      z,
    ),
    tickets_open: c.val("SELECT COUNT(*) FROM tickets WHERE status<>'closed'"),
    services: c.val("SELECT COUNT(*) FROM services WHERE kind<>'status' AND ts BETWEEN ? AND ?", a, z),
    service_cost: c.val('SELECT ROUND(SUM(cost),2) FROM services WHERE ts BETWEEN ? AND ?', a, z) || 0,
    machine_hours: c.all(
      "SELECT m.id,m.name,ROUND(SUM(b.used_hours),1) AS hours FROM bookings b JOIN machines m ON m.id=b.machine_id WHERE b.status='done' AND b.start BETWEEN ? AND ? GROUP BY m.id ORDER BY 3 DESC",
      a,
      z,
    ),
    meets: c.all(
      "SELECT m.title,m.start,g.name AS program,(SELECT SUM(present) FROM attendance WHERE meet_id=m.id) AS came,(SELECT COUNT(*) FROM attendance WHERE meet_id=m.id) AS listed FROM meets m JOIN programs g ON g.id=m.program_id WHERE m.status='done' AND m.start BETWEEN ? AND ? ORDER BY m.start",
      a,
      z,
    ),
    joined: c.val('SELECT COUNT(*) FROM people WHERE joined BETWEEN ? AND ?', a, z),
    late: open_loans(c)
      .filter(x => x.late)
      .map(x => ({ item: x.item, who: x.who, late: x.late })),
    buying: c.all("SELECT code,title,status FROM reqs WHERE status IN('submitted','approved','ordered')"),
    care: due_plans(c, ['overdue']).map(p => ({ machine: p.machine, title: p.title })),
    ventures: c.all(
      'SELECT v.name,s.from_stage,s.to_stage,s.reason FROM stage_log s JOIN ventures v ON v.id=s.venture_id WHERE s.ts BETWEEN ? AND ? ORDER BY s.id',
      a,
      z,
    ),
    checks: c.all(
      "SELECT k.title, SUM(ch.done_at IS NOT NULL) AS done FROM checklists k LEFT JOIN checks ch ON ch.checklist_id=k.id AND ch.day BETWEEN ? AND ? WHERE k.active=1 AND k.cadence='daily' GROUP BY k.id",
      a,
      end.iso(),
    ),
  };
}
api('GET', '/api/report', 'report', report);

/** One calendar for bookings, sessions, tasks, milestones, project dates and care. */
export function calendar(c) {
  const a = (c.query.from ?? null) || db.today();
  const z = (c.query.to ?? null) || Day.today().plus(span.days(30)).iso();
  const ev = [];
  for (const b of booking_rows(c, 'AND b.start>=? AND b.start<=?', a, z + 'T23:59')) {
    ev.push({
      kind: 'booking',
      day: b.start.slice(0, 10),
      time: b.start.slice(11, 16),
      title: b.machine,
      sub: b.who,
      link: `/machines/${b.machine_id}`,
    });
  }
  for (const m of meet_rows(c, "WHERE m.start>=? AND m.start<=? AND m.status<>'cancelled'", a, z + 'T23:59')) {
    ev.push({
      kind: 'session',
      day: m.start.slice(0, 10),
      time: m.start.slice(11, 16),
      title: m.title,
      sub: m.program,
      link: `/programs/${m.program_id}`,
    });
  }
  for (const t of task_rows(c, "WHERE t.status<>'done' AND t.due BETWEEN ? AND ?", a, z)) {
    ev.push({
      kind: 'task',
      day: t.due,
      time: '',
      title: t.title,
      sub: t.assignee || 'Unassigned',
      link: t.project_id ? `/projects/${t.project_id}` : t.program_id ? `/programs/${t.program_id}/plan` : '/me',
    });
  }
  for (const p of c.all("SELECT p.*, g.name AS program FROM phases p JOIN programs g ON g.id=p.program_id WHERE p.done_at IS NULL AND g.status<>'closed' AND p.due BETWEEN ? AND ?", a, z)) {
    ev.push({ kind: 'milestone', day: p.due, time: '', title: `${p.title} ends`, sub: p.program, link: `/programs/${p.program_id}/plan` });
  }
  if (can(c.user, 'report')) {
    for (const r of risk_rows(c, "WHERE r.kind='decision' AND r.closed_at IS NULL AND g.status<>'closed' AND r.due BETWEEN ? AND ?", a, z)) {
      ev.push({ kind: 'milestone', day: r.due, time: '', title: `Decide: ${r.title}`, sub: r.program, link: `/programs/${r.program_id}/risks` });
    }
  }
  for (const m of c.all(
    "SELECT m.*,p.name AS project FROM milestones m JOIN projects p ON p.id=m.project_id WHERE m.done_at IS NULL AND p.status<>'archived' AND m.due BETWEEN ? AND ?",
    a,
    z,
  )) {
    ev.push({ kind: 'milestone', day: m.due, time: '', title: m.title, sub: m.project, link: `/projects/${m.project_id}` });
  }
  for (const p of due_plans(c, ['overdue', 'soon', 'ok'])) {
    if (p.due && a <= p.due && p.due <= z) {
      ev.push({ kind: 'care', day: p.due, time: '', title: p.title, sub: p.machine, link: `/machines/${p.machine_id}` });
    }
  }
  return sorted(list(ev), e => [e.day, e.time || '99']);
}
api('GET', '/api/calendar', 'view', calendar);

/** How alike two words are, from 0 to 1: matching blocks found longest first, as in Python's difflib. */
function alike(a, b) {
  const blocks = (a0, a1, b0, b1) => {
    let best = 0,
      ai = a0,
      bi = b0;
    for (let i = a0; i < a1; i++)
      for (let j = b0; j < b1; j++) {
        let k = 0;
        while (i + k < a1 && j + k < b1 && a[i + k] === b[j + k]) k++;
        if (k > best) [best, ai, bi] = [k, i, j];
      }
    return best ? best + blocks(a0, ai, b0, bi) + blocks(ai + best, a1, bi + best, b1) : 0;
  };
  return (2 * blocks(0, a.length, 0, b.length)) / (a.length + b.length);
}
export function close(a, b) {
  if (a === b) return 1;
  if (/^\d/.test(a) || /^\d/.test(b)) {
    // 220 must never match 2200; "10k" may match "10k" or "10" + unit
    const na = /^[\d.]*/.exec(a)[0],
      nb = /^[\d.]*/.exec(b)[0];
    return na && na === nb && (a === na || b === nb) ? 0.8 : 0;
  }
  if (a.length >= 3 && b.length >= 3 && (b.startsWith(a) || a.startsWith(b))) return 0.85;
  if (a.length >= 4 && b.length >= 4) {
    const r = alike(a, b);
    return r >= 0.74 ? r * 0.9 : 0;
  }
  return 0;
}
