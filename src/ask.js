// Ask: plain-language commands without a language model.
//   1. tidy   number words, fillers and common mis-hearings
//   2. route  an ordered list of patterns picks one intent
//   3. fill   names are matched against live records, dates and amounts are parsed
// Nothing here changes data. Anything that would is returned as a card the person confirms.
import * as db from './db.js';
import { api, bad, can, fmt } from './core.js';
import {
  findIter,
  yes,
  len,
  list,
  has,
  firstFull,
  str,
  int,
  float,
  mod,
  range,
  sorted,
  splitWords,
  isDigits,
  strip,
  search,
  matchStart,
  fullMatch,
  sub,
  span,
  Day, maxOf } from './util.js';
import { checklists } from './library.js';
import { booking_rows, clash, due_plans, free_slots, impact, list_machines, nice } from './machines.js';
import { Matcher, matcher, ready, search_all, search_pages, stem, today, words } from './smart.js';
import { KINDS, kit_state, list_items, open_loans, reorder } from './stock.js';
import { look, portfolio, risk_rows } from './programs.js';
import { meet_rows, people_rows, project_rows, task_rows, venture_view } from './work.js';

export const UNITS = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

export const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

export const FILLER =
  /\b(please|hey|hi|hello|fab os|fabos|ok|okay|can you|could you|would you|i want to|i'd like to|i would like to|i need to|just|kindly|um|uh|bhai|yaar|zara)\b/;

export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Read a spoken number from the front of a word list: (value, words used). */
export function number_at(ws) {
  let total, used, i, w, parts;
  total = used = i = 0;
  while (i < len(ws)) {
    w = ws[i];
    parts = w.split('-');
    if (len(parts) === 2 && has(TENS, parts[0]) && has(UNITS, parts[1])) {
      total += TENS[parts[0]] + UNITS[parts[1]];
    } else if (has(TENS, w) && mod(total, 100) === 0) {
      total += TENS[w];
    } else if (has(UNITS, w) && mod(total, 10) === 0 && (mod(total, 100) === 0 || (0 < UNITS[w] && UNITS[w] < 10))) {
      total += UNITS[w];
    } else if (w === 'hundred' && 0 < total && total < 10) {
      total *= 100;
    } else if (w === 'and' && total >= 100 && i + 1 < len(ws) && (has(TENS, ws[i + 1]) || has(UNITS, ws[i + 1]))) {
      i += 1;
      continue;
    } else {
      break;
    }
    i += 1;
    used = i;
  }
  return [total, used];
}

export function tidy(text) {
  let n, used;
  let t = ' ' + text.toLowerCase().trim() + ' ';
  t = t.replaceAll('’', "'").replaceAll('“', '"').replaceAll('”', '"');
  t = sub(/\bi'?ve\b/, 'i have', t);
  t = sub(FILLER, ' ', t);
  t = sub(/\ba couple( of)?\b/, '2', t);
  t = sub(/\b(?:a|one) dozen\b/, '12', t);
  t = sub(/\bhalf a dozen\b/, '6', t);
  let [out, toks, i] = [[], splitWords(t), 0];
  while (i < len(toks)) {
    [n, used] = number_at(list(toks.slice(i, i + 6)).map(w => strip(w, ',')));
    if (yes(used) && !(used === 1 && strip(toks[i], ',') === 'one')) {
      out.push(str(n));
      i += used;
    } else {
      out.push(toks[i]);
      i += 1;
    }
  }
  return strip(sub(/\s+/, ' ', list(out).join(' ')), ' ?.!,');
}

// ---------------------------------------------------------------- dates, times
/** Return (iso date or None, text without the date words). */
export function find_date(t, base = null) {
  let m, n, want, gap, d;
  base = base || Day.today();
  const cut = m => {
    return sub(/\s+/, ' ', t.slice(0, m.start()) + ' ' + t.slice(m.end())).trim();
  };
  for (const [rx, days] of [
    ['\\b(?:by |on |for )?day after tomorrow\\b', 2],
    ['\\b(?:by |on |for )?(?:tomorrow|tmrw|kal)\\b', 1],
    ['\\b(?:by |for )?(?:today|tonight|aaj)\\b', 0],
  ]) {
    m = search(rx, t);
    if (yes(m)) {
      return [base.plus(span.days(days)).iso(), cut(m)];
    }
  }
  m = search(/\b(?:in|after) (\d+) (day|week|month)s?\b/, t);
  if (yes(m)) {
    n = int(m[1]) * { day: 1, week: 7, month: 30 }[m[2]];
    return [base.plus(span.days(Math.min(n, 3650))).iso(), cut(m)];
  }
  m = search(/\b(?:by |on |for |until |till )?(next |this )?(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b/, t);
  if (
    (yes(m) && !search(/\bsun\b|\bsat\b|\bmon\b|\bwed\b/, m[0])) ||
    (yes(m) && ['mon', 'wed', 'sat', 'sun'].includes(splitWords(m[0].trim()).at(-1)) && matchStart(/(by|on|for|next|this|until|till)\b/, m[0]))
  ) {
    want = list(DAYS)
      .map((x, i) => [i, x])
      .filter(([i, d]) => d.startsWith(m[2].slice(0, 3)))
      .map(([i, d]) => i)[0];
    gap = mod(want - base.weekday(), 7);
    if (gap === 0 || (yes(m[1]) && m[1].trim() === 'next' && gap < 7 - base.weekday())) {
      gap += gap === 0 || yes(m[1]) ? 7 : 0;
    }
    return [base.plus(span.days(gap)).iso(), cut(m)];
  }
  m = search(/\b(?:by |on |for )?(\d{4})-(\d{2})-(\d{2})\b/, t);
  if (yes(m)) {
    try {
      return [Day.of(int(m[1]), int(m[2]), int(m[3])).iso(), cut(m)];
    } catch {
      return [null, t];
    }
  }
  const mon = list(MONTHS).join('|');
  m = search(new RegExp(String.raw`\b(?:by |on |for )?(\d{1,2})(?:st|nd|rd|th)? (?:of )?(${mon})[a-z]*\b`), t);
  let a = yes(m) ? [m[1], m[2]] : null;
  if (!yes(m)) {
    m = search(new RegExp(String.raw`\b(?:by |on |for )?(${mon})[a-z]* (\d{1,2})(?:st|nd|rd|th)?\b`), t);
    a = yes(m) ? [m[2], m[1]] : null;
  }
  if (yes(m)) {
    try {
      d = Day.of(base.year, MONTHS.indexOf(a[1]) + 1, int(a[0]));
      if (d < base.plus(-span.days(30))) {
        d = Day.of(base.year + 1, d.month, d.day);
      }
      return [d.iso(), cut(m)];
    } catch {
      return [null, t];
    }
  }
  return [null, t];
}

export function to_time(h, mi, ap, hint = null) {
  [h, mi] = [int(h), int(mi || 0)];
  ap = ap || hint;
  if (h > 23 || mi > 59) {
    return null;
  }
  if (yes(ap)) {
    if (h > 12) {
      return h * 60 + mi;
    }
    h = mod(h, 12) + (ap.startsWith('p') ? 12 : 0);
  } else if (1 <= h && h <= 7) {
    h += 12;
  }
  return h * 60 + mi;
}

/** Return (start_min, end_min, rest). '3 to 5pm', '2:30pm for 90 minutes', 'for 2 hours at 10'. */
export function find_span(t) {
  let n, a, b;
  let length = null;
  let m = search(/\bfor (?:(\d+(?:\.\d+)?|an|a|half an) ?(hours?|hrs?|h|minutes?|mins?|min))(?: (?:and )?(\d+) ?(?:minutes?|mins?))?\b/, t);
  if (yes(m)) {
    n = ({ an: 1, a: 1, 'half an': 0.5 }[m[1]] ?? null) || float(m[1]);
    length = int(n * (m[2].startsWith('h') ? 60 : 1)) + int(m[3] || 0);
    t = (t.slice(0, m.start()) + ' ' + t.slice(m.end())).trim();
  }
  const tm = '(\\d{1,2})(?:[:.](\\d{2}))? ?(am|pm|a\\.m\\.|p\\.m\\.)?';
  m = search(new RegExp(String.raw`\b(?:from |at |between )?${tm} ?(?:to|till|until|-|–|and) ?${tm}(?=\s|$)`), t);
  if (yes(m)) {
    [a, b] = [
      to_time(m[1], m[2], m[3], yes(m[6]) && int(m[1]) <= mod(int(m[4]), 12) + (int(m[4]) === 12 ? 12 : 0) ? m[6] : null),
      to_time(m[4], m[5], m[6]),
    ];
    if (a != null && b != null) {
      if (b <= a && b + 720 < 1440) {
        b += 720;
      }
      return [a, b, sub(/\s+/, ' ', t.slice(0, m.start()) + ' ' + t.slice(m.end())).trim()];
    }
  }
  m = search(new RegExp(String.raw`\b(?:at|from|around) ${tm}(?=\s|$)`), t) || search(/\b(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)\b/, t);
  if (yes(m)) {
    a = to_time(m[1], m[2], m[3]);
    if (a != null) {
      return [a, a + (length || 60), sub(/\s+/, ' ', t.slice(0, m.start()) + ' ' + t.slice(m.end())).trim()];
    }
  }
  for (const [w, a] of [
    ['morning', 600],
    ['afternoon', 840],
    ['evening', 1020],
  ]) {
    if (search(new RegExp(String.raw`\b(?:in the |this )?${w}\b`), t)) {
      return [a, a + (length || 60), sub(new RegExp(String.raw`\b(?:in the |this )?${w}\b`), '', t).trim()];
    }
  }
  return [null, length, t];
}

export function clock(m) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(mod(m, 60)).padStart(2, '0')}`;
}

// -------------------------------------------------------------- answer helpers
export function answer(title, text = '', rows = null, { speak = null, link = null, tone = '', more = null } = {}) {
  return { kind: 'answer', title, text, rows: rows || [], speak: speak || (title + '. ' + text).trim(), link, tone, more: more || [] };
}

export function confirm(title, fields, method, url, label, { body = null, text = '', warn = '', speak = null, done = 'Done' } = {}) {
  return {
    kind: 'confirm',
    title,
    text,
    warn,
    fields,
    action: { method, url, label, body: body || {}, done },
    speak: speak || `${title}. Please check and confirm.`,
  };
}

/** Several records fit. `template` re-asks with the picked name in place of {}. */
export function choose(title, options, template) {
  return {
    kind: 'choose',
    title,
    options: list(options).map(o => ({ label: o.label, sub: o.sub ?? '', ask: template.replaceAll('{}', o.code) })),
    speak: title,
  };
}

export function F(name, label, type_, value = null, kw = {}) {
  return { name, label, type: type_, value, ...kw };
}

export class Ask {
  constructor(c, text) {
    [this.c, this.raw, this.t] = [c, text.trim(), tidy(text)];
    this._m = {};
  }

  match(table, text, floor = 0.6, limit = 6) {
    let full, r;
    text = sub(/\ba\b(?=\s+\w)/, ' ', text);
    text = sub(/\b(the|an|of|some|any|my|our|for|in|on|from|to|at|is|are|with|there|left|stock|pieces?|pcs|units?|nos)\b/, ' ', text);
    const code = search(/\b(cmp|con|tol|kit|mch|prj|set|pgm|ven)[- ]?(\d{3,5})\b/, text);
    if (!has(this._m, table)) {
      this._m[table] = matcher(this.c, table);
    }
    if (yes(code)) {
      full = `${code[1]}-${code[2]}`.toUpperCase();
      r = table !== 'users' ? this.c.one(`SELECT id,name FROM ${table} WHERE code=?`, full) : null;
      if (yes(r)) {
        return [[2.0, r.id, r.name]];
      }
    }
    return this._m[table].find(text, limit, floor);
  }

  /** (row, others): row is None when several names fit equally well. */
  best(table, text, floor = 0.6, gap = 0.08) {
    const hits = this.match(table, text, floor);
    if (!yes(hits)) {
      return [null, []];
    }
    if (len(hits) === 1 || hits[0][0] - hits[1][0] >= gap || gap === 0) {
      return [hits[0], hits.slice(1)];
    }
    return [null, list(hits).filter(h => hits[0][0] - h[0] < gap)];
  }

  /** '3 servos for the arm project' -> ('3 servos', project row). Only splits if a project really matches. */
  split(text, glue = ['for', 'to', 'on']) {
    let tail, p, _;
    for (const m of [...[...findIter(new RegExp(String.raw`\b(?:` + list(glue).join('|') + String.raw`)\b`), text)]].reverse()) {
      tail = sub(/\b(project|build|the)\b/, ' ', text.slice(m.end())).trim();
      if (yes(tail)) {
        [p, _] = this.best('projects', tail, 0.62, 0);
        if (yes(p)) {
          return [text.slice(0, m.start()).trim(), p];
        }
      }
    }
    return [text, null];
  }

  run() {
    let m, r;
    if (!yes(this.t)) {
      return this.help();
    }
    for (const [rx, fn] of list(INTENTS)) {
      m = search(rx, this.t);
      if (yes(m)) {
        r = fn.call(this, m);
        if (yes(r)) {
          return r;
        }
      }
    }
    return this.fallback();
  }

  help(..._) {
    return {
      kind: 'help',
      title: 'Try saying',
      speak: 'Here are some things you can ask.',
      groups: [
        {
          name: 'Programs',
          examples: ['How are the programs doing?', "What's at risk?", 'Which goals are behind?', 'Decisions waiting', 'Add risk exams clash with sessions for school maker days'],
        },
        { name: 'People and sessions', examples: ['Who has gone quiet?', 'How many learners do we have?', 'Sessions this week', "Who's in today's session?"] },
        {
          name: 'Stock',
          examples: ['Took 3 servo motors for robotic arm', 'Where are the jumper wires?', 'Return the multimeter', "What's running low?"],
        },
        {
          name: 'Machines',
          examples: ['Book the laser cutter tomorrow 3 to 5pm', '3D printer nozzle is clogged', 'Is the drill free?', 'What maintenance is due?'],
        },
        {
          name: 'Work',
          examples: ['Is robotic arm ready?', "What's stuck?", 'Remind me to clean the soldering station on Friday', "Who's in today's session?"],
        },
        { name: 'Learning', examples: ['How do I solder?', 'Can we run owl circuit for 30?', 'New idea: smart dustbin', 'Weekly report'] },
      ],
    };
  }

  fallback() {
    let n;
    this.c.query.q = this.t;
    const groups = search_all(this.c);
    const rows = list(groups)
      .flatMap(g => list(g.hits.slice(0, 4)).map(h => ({ title: h.title, sub: `${g.group} · ${h.sub}`, link: h.link })))
      .slice(0, 12);
    if (yes(rows)) {
      n = len(rows);
      return answer(`${n} thing${n > 1 ? 's' : ''} found`, "I wasn't sure what to do with that, so here's what matches.", rows, {
        speak: `I found ${n} matches.`,
      });
    }
    return { ...this.help(), title: "I didn't get that. Try one of these", speak: "Sorry, I didn't get that." };
  }

  item_choice(others, template, title = 'Which one?') {
    let r;
    const opts = [];
    for (const [_, id_, name] of list(others.slice(0, 6))) {
      r = list_items(this.c, 'WHERE i.id=?', id_)[0];
      opts.push({ label: name, sub: `${r.qty != null ? fmt(r.qty) : 'not counted'} · ${r.places || 'no place'}`, code: r.code });
    }
    return choose(title, opts, template);
  }

  qty_item(text) {
    let whole, _;
    const m = search(/(?<![\w.\-])(\d+(?:\.\d+)?)(?: ?(?:x|×|pcs|pieces?|units?|nos?|meters?|m|packs?|sets?)\b)?(?: of)?\s+(?=\S)/, text);
    let [qty, rest] = [null, text];
    if (yes(m)) {
      [whole, _] = this.best('items', text, 0.97, 0.05);
      if (!(yes(whole) && words(whole[2])[0] === m[1])) {
        [qty, rest] = [float(m[1]), (text.slice(0, m.start()) + ' ' + text.slice(m.end())).trim()];
      }
    }
    return [qty, sub(/^(a|an|one|some|the)\b/, '', rest).trim()];
  }

  take(m) {
    let due, k, _, near, days;
    let [body, project] = this.split(m.x);
    [due, body] = find_date(body);
    const [qty, name] = this.qty_item(body);
    const kit = search(/\bkits?\b/, name);
    if (yes(kit)) {
      [k, _] = this.best('kits', sub(/\bkits?\b/, '', name), 0.7, 0);
      if (yes(k)) {
        return this.kit_card(k, int(qty || 1));
      }
    }
    const [hit, others] = this.best('items', name);
    const q = yes(qty) ? fmt(qty) : '1';
    if (!yes(hit)) {
      if (yes(others)) {
        return this.item_choice(others, `take ${q} {}` + (yes(project) ? ` for ${project[2]}` : ''));
      }
      near = yes(name) ? this.match('items', name, 0.38, 5) : [];
      if (yes(near)) {
        return this.item_choice(near, `take ${q} {}` + (yes(project) ? ` for ${project[2]}` : ''), `Nothing is called “${name}”. One of these?`);
      }
      return yes(name)
        ? answer('No such item', `Nothing in stock is called “${name}”.`, [{ title: 'Look through the inventory', sub: '', link: '/stock' }])
        : null;
    }
    const r = list_items(this.c, 'WHERE i.id=?', hit[1])[0];
    const verb = m.v;
    const borrow = r.returnable || ['borrow', 'lend', 'loan', 'check'].some(x => verb.startsWith(x));
    const have = r.qty != null ? fmt(r.qty) : 'not counted';
    const want = qty || 1;
    let warn = r.qty != null && !r.uncounted && want > r.qty ? `Only ${have} in stock.` : '';
    if (r.hazard) {
      warn = (warn + ` Handle with care: ${r.hazard}.`).trim();
    }
    const fields = [
      F('item_id', 'Item', 'item', hit[1], { text: hit[2] }),
      F('qty', 'Quantity', 'number', want),
      F('project_id', 'Project', 'project', yes(project) ? project[1] : null, { text: yes(project) ? project[2] : '' }),
      F('borrow', 'Bringing it back', 'toggle', yes(borrow) ? 1 : 0),
    ];
    if (yes(borrow)) {
      days = int(db.settings(this.c).loan_days);
      fields.push(F('due', 'Back by', 'date', due || Day.today().plus(span.days(days)).iso()));
    }
    return confirm(`${yes(borrow) ? 'Borrow' : 'Take'} ${fmt(want)} × ${hit[2]}`, fields, 'POST', '/api/stock/take', 'Take it', {
      text: `In stock: ${have} · ${r.places || 'no place set'}`,
      warn,
      speak: `${yes(borrow) ? 'Borrow' : 'Take'} ${fmt(want)} ${hit[2]}${yes(project) ? ' for ' + project[2] : ''}? ${warn}`,
      done: `Logged ${fmt(want)} × ${hit[2]}`,
    });
  }

  give_back(m) {
    let ln, n, whose;
    let body = m.x;
    const how = search(/\b(damaged|broken|burnt|not working)\b/, body) ? 'damaged' : search(/\blost\b/, body) ? 'lost' : 'ok';
    body = sub(/\b(damaged|broken|burnt|not working|lost)\b/, '', body);
    const [qty, name] = this.qty_item(body);
    const loans = open_loans(this.c);
    const mine = list(loans).filter(ln => ln.user_id === this.c.user.id);
    if (!yes(name) || fullMatch(/(my |the )?(stuff|things|everything|all|loans?|items?)/, name)) {
      if (!yes(mine)) {
        return answer('Nothing to return', 'You have nothing out on loan.');
      }
      return answer(
        `You have ${len(mine)} out`,
        'Tap one to return it.',
        list(mine).map(ln => ({ title: `${fmt(ln.left)} × ${ln.item}`, sub: `due ${ln.due}`, link: '/me', ask: `return ${ln.code}` })),
      );
    }
    const hits = Object.fromEntries(this.match('items', name, 0.55, 12).map(h => [h[1], h[0]]));
    const fit = sorted(
      list(
        firstFull(
          list(mine).filter(ln => has(hits, ln.item_id)),
          list(loans).filter(ln => has(hits, ln.item_id)),
        ),
      ),
      ln => -hits[ln.item_id],
    );
    if (yes(fit)) {
      ln = fit[0];
      n = Math.min(qty || ln.left, ln.left);
      whose = ln.user_id === this.c.user.id ? '' : ` (taken by ${ln.who})`;
      return confirm(
        `Return ${fmt(n)} × ${ln.item}${whose}`,
        [
          F('qty', 'Quantity', 'number', n),
          F('condition', 'Condition', 'choice', how, {
            options: [
              ['ok', 'Good'],
              ['damaged', 'Damaged'],
              ['lost', 'Lost'],
            ],
          }),
        ],
        'POST',
        `/api/loans/${ln.id}/return`,
        'Return it',
        { text: `Goes back to ${ln.location}` + (ln.bin ? `, ${ln.bin}` : ''), done: `${ln.item} returned` },
      );
    }
    const [hit, others] = this.best('items', name);
    if (yes(hit)) {
      return confirm(
        `Put back ${fmt(qty || 1)} × ${hit[2]}`,
        [F('item_id', 'Item', 'item', hit[1], { text: hit[2] }), F('qty', 'Quantity', 'number', qty || 1)],
        'POST',
        '/api/stock/add',
        'Put it back',
        { body: { reason: 'putback' }, text: "Nobody has this on loan, so it's added back to stock as unused parts.", done: 'Back in stock' },
      );
    }
    return yes(others) ? this.item_choice(others, `return ${fmt(qty || 1)} {}`) : answer('Nothing matches', `No loan or item is called “${name}”.`);
  }

  restock(m) {
    if (!can(this.c.user, 'stock.receive')) {
      return answer('Ask a trainer or admin', 'Interns can take, return and put back, but not book in new stock.');
    }
    const [qty, name] = this.qty_item(sub(/\b(to|in|into) (the )?(stock|inventory)\b/, '', m.x));
    if (!yes(qty)) {
      return null;
    }
    const [hit, others] = this.best('items', name);
    if (!yes(hit)) {
      return yes(others)
        ? this.item_choice(others, `add ${fmt(qty)} {}`)
        : answer('New item?', `Nothing is called “${name}” yet.`, [
            { title: `Add “${name}” to the inventory`, sub: 'Opens the form', link: `/stock?new=${name}` },
          ]);
    }
    const r = list_items(this.c, 'WHERE i.id=?', hit[1])[0];
    const home = this.c.one(
      'SELECT s.location_id,s.bin,l.name FROM stock s JOIN locations l ON l.id=s.location_id WHERE item_id=? ORDER BY qty DESC',
      hit[1],
    );
    return confirm(
      `Add ${fmt(qty)} × ${hit[2]}`,
      [
        F('item_id', 'Item', 'item', hit[1], { text: hit[2] }),
        F('qty', 'Quantity', 'number', qty),
        F('location_id', 'Goes in', 'location', yes(home) ? home.location_id : null),
        F('bin', 'Drawer', 'text', yes(home) ? home.bin : ''),
      ],
      'POST',
      '/api/stock/add',
      'Add to stock',
      { body: { reason: 'restock' }, text: `Now: ${r.qty != null ? fmt(r.qty) : 'not counted'}`, done: `Added ${fmt(qty)} × ${hit[2]}` },
    );
  }

  find_item(m) {
    let mc, _, mm, rows, r, head, o;
    const name = sub(/\b(do we have|have|got|find|kept|located|stored|many|much|hai|hain|do|we)\b/, ' ', m.x);
    const [qty, bare] = this.qty_item(name);
    let [hit, others] = this.best('items', bare || name);
    if (!yes(hit) && !yes(others)) {
      [mc, _] = this.best('machines', name, 0.66, 0);
      if (!yes(mc)) {
        others = this.match('items', bare || name, 0.42, 5);
      }
      if (yes(mc)) {
        mm = list_machines(this.c, 'WHERE m.id=?', mc[1])[0];
        return answer(mm.name, mm.location || 'No place set yet', undefined, { link: `/machines/${mc[1]}` });
      }
      if (!yes(others)) {
        return null;
      }
    }
    if (!yes(hit)) {
      rows = [];
      for (const [_, id_, nm] of list(others.slice(0, 6))) {
        r = list_items(this.c, 'WHERE i.id=?', id_)[0];
        rows.push({ title: nm, sub: r.places || 'No place set', badge: r.qty != null ? fmt(r.qty) : 'not counted', link: `/items/${id_}` });
      }
      return answer(`${len(rows)} kinds match`, '', rows, {
        speak: list(rows.slice(0, 3))
          .map(x => `${x.title}: ${x.badge}, in ${x.sub}`)
          .join('. '),
      });
    }
    r = list_items(this.c, 'WHERE i.id=?', hit[1])[0];
    if (r.qty == null) {
      head = `${r.name}: not counted yet`;
    } else {
      head = `${fmt(r.qty)} ${r.unit} of ${r.name}` + (r.uncounted ? ' or more' : '');
    }
    const bits = [r.places ? r.places.replaceAll(' | ', '; ') : 'No place set'];
    if (yes(r.out)) {
      bits.push(`${fmt(r.out)} on loan`);
    }
    if (yes(r.reserved)) {
      bits.push(`${fmt(r.reserved)} reserved`);
    }
    if (yes(qty) && r.qty != null) {
      bits.unshift(r.free >= qty ? "Yes, that's enough." : `Not enough for ${fmt(qty)}.`);
    }
    const res = answer(head, list(bits).join(' · '), undefined, {
      link: `/items/${r.id}`,
      speak: `${head}. In ${!r.places ? bits.at(-1) : r.places.replaceAll(' | ', ' and ').replaceAll(' · ', ', drawer ')}`,
    });
    res.more = [{ label: 'Take some', ask: `take 1 ${r.code}` }];
    for (const [score, id_, nm] of list(others.slice(0, 4))) {
      if (score >= 0.8) {
        o = list_items(this.c, 'WHERE i.id=?', id_)[0];
        res.rows.push({ title: nm, sub: o.places || 'No place set', badge: o.qty != null ? fmt(o.qty) : 'not counted', link: `/items/${id_}` });
      }
    }
    return res;
  }

  low(..._) {
    let n;
    const rows = reorder(this.c);
    if (!yes(rows)) {
      n = this.c.val("SELECT COUNT(*) FROM items WHERE status='active' AND min_qty>0");
      return answer('Nothing needs reordering', yes(n) ? '' : "Set reorder levels on items you can't run out of, and they'll show here.", undefined, {
        link: '/buying',
      });
    }
    return answer(
      `${len(rows)} to reorder`,
      '',
      list(rows.slice(0, 12)).map(r => ({ title: r.name, sub: list(r.why).join('; '), badge: `buy ${r.buy}`, link: `/items/${r.id}` })),
      {
        link: '/buying',
        speak:
          `${len(rows)} items to reorder: ` +
          list(rows.slice(0, 4))
            .map(r => r.name)
            .join(', '),
      },
    );
  }

  overdue(..._) {
    const rows = open_loans(this.c).filter(ln => ln.late);
    return answer(
      yes(rows) ? `${len(rows)} overdue` : 'Nothing is overdue',
      '',
      list(rows.slice(0, 12)).map(ln => ({
        title: `${fmt(ln.left)} × ${ln.item}`,
        sub: `${ln.person || ln.who} · ${ln.late} days late`,
        link: '/stock/loans',
      })),
      {
        link: '/stock/loans',
        speak:
          list(rows.slice(0, 3))
            .map(ln => `${ln.who} has ${ln.item}, ${ln.late} days late`)
            .join(', ') || 'Nothing is overdue',
      },
    );
  }

  who_has(m) {
    const hits = new Set(this.match('items', m.x, 0.55, 10).map(h => h[1]));
    const rows = open_loans(this.c).filter(ln => has(hits, ln.item_id));
    if (!yes(hits)) {
      return null;
    }
    return answer(
      yes(rows) ? `${len(rows)} on loan` : 'Nobody has one out',
      '',
      list(rows).map(ln => ({
        title: ln.person || ln.who,
        sub: `${fmt(ln.left)} × ${ln.item}, due ${ln.due}`,
        badge: ln.late ? `${ln.late}d late` : '',
        link: `/items/${ln.item_id}`,
      })),
      {
        speak:
          list(rows.slice(0, 3))
            .map(ln => `${ln.who} has ${fmt(ln.left)} ${ln.item}`)
            .join('; ') || 'Nobody has one out',
      },
    );
  }

  my_loans(..._) {
    const rows = open_loans(this.c).filter(ln => ln.user_id === this.c.user.id);
    return answer(
      yes(rows) ? `You have ${len(rows)} thing${len(rows) !== 1 ? 's' : ''} out` : 'You have nothing out',
      '',
      list(rows).map(ln => ({
        title: `${fmt(ln.left)} × ${ln.item}`,
        sub: `due ${ln.due}`,
        badge: ln.late ? `${ln.late}d late` : '',
        ask: `return ${ln.code}`,
      })),
      { link: '/me' },
    );
  }

  kit_card(k, n) {
    const kk = kit_state(this.c, this.c.one('SELECT * FROM kits WHERE id=?', k[1]));
    const short = list(kk.lines)
      .filter(ln => ln.have != null && !ln.uncounted && ln.have < ln.qty * n)
      .map(ln => `${ln.label} (need ${fmt(ln.qty * n)}, have ${fmt(ln.have)})`);
    return confirm(`Take ${n} × ${kk.name} kit`, [F('times', 'How many kits', 'number', n)], 'POST', `/api/kits/${k[1]}/use`, 'Take the kits', {
      text: `${len(kk.lines)} kinds of parts each. Reusable ones are logged as a loan.`,
      warn: yes(short) ? 'Short: ' + list(short.slice(0, 4)).join('; ') : '',
      done: `${n} kits taken`,
    });
  }

  kit_check(m) {
    let need, state;
    const n = yes(m.n) ? int(float(m.n)) : 1;
    const [k, others] = this.best('kits', sub(/\b(kits?|activity|session|students?|kids|children|people|learners)\b/, ' ', m.x), 0.6, 0);
    if (!yes(k)) {
      return null;
    }
    const kk = kit_state(this.c, this.c.one('SELECT * FROM kits WHERE id=?', k[1]));
    const rows = [];
    const times = Math.max(1, -Math.floor(-n / Math.max(1, kk.serves)));
    for (const ln of list(kk.lines)) {
      need = ln.qty * times;
      state = !ln.item_id ? 'not linked to stock' : ln.have == null ? 'not counted' : ln.have >= need ? 'ok' : `short ${fmt(need - ln.have)}`;
      rows.push({ title: ln.label, sub: `need ${fmt(need)}` + (ln.have != null ? `, have ${fmt(ln.have)}` : ''), badge: state });
    }
    const shorts = list(rows).filter(r => r.badge.startsWith('short'));
    const unsure = list(rows).filter(r => r.badge.startsWith('not'));
    const head = yes(shorts)
      ? `Not yet: ${len(shorts)} part${len(shorts) > 1 ? 's' : ''} short`
      : yes(unsure)
        ? `Probably. ${len(unsure)} to check by eye`
        : `Yes, ${kk.name} is ready for ${n}`;
    return answer(
      head,
      `${kk.name} · ${times} kit${times > 1 ? 's' : ''}`,
      sorted(list(rows), r => [!r.badge.startsWith('short'), r.badge === 'ok']),
      { link: `/kits/${k[1]}`, tone: yes(shorts) ? 'warn' : '' },
    );
  }

  machine_in(text, floor = 0.62) {
    let run;
    text = sub(
      /\b(is|are|the|book|reserve|broken|free|available|status|of|working|not|machine|who|using|has|report|fault|on|issue|problem|with)\b/,
      ' ',
      text,
    );
    const [hit, others] = this.best('machines', text, floor, 0.05);
    if (yes(hit) || yes(others)) {
      return [hit, others];
    }
    let [ws, top] = [splitWords(text), []];
    for (const size of [4, 3, 2, 1]) {
      for (const i of range(len(ws) - size + 1)) {
        run = list(ws.slice(i, i + size)).join(' ');
        if (size > 1 || (len(run) > 3 && !isDigits(run))) {
          top.push(...this.match('machines', run, 0.8));
        }
      }
      if (yes(top)) {
        break;
      }
    }
    const best = {};
    for (const [sc, id_, name] of list(top)) {
      best[id_] = maxOf([best[id_] ?? [0], [sc, id_, name]]);
    }
    top = sorted(Object.values(best), x => -x[0]);
    if (!yes(top)) {
      return [null, []];
    }
    return len(top) === 1 || top[0][0] - top[1][0] >= 0.05 ? [top[0], top.slice(1)] : [null, top];
  }

  book(m) {
    let day, a, b, opts, tail, slot, start, end, hitb, alt, alts;
    let [x, project] = this.split(m.x, ['for']);
    [day, x] = find_date(x);
    [a, b, x] = find_span(x);
    const [hit, others] = this.machine_in(x);
    if (!yes(hit)) {
      if (yes(others)) {
        opts = list(others).map(([_, i, n]) => ({ label: n, sub: '', code: this.c.val('SELECT code FROM machines WHERE id=?', i) }));
        tail = (!!yes(day) ? ` on ${day}` : '') + (a != null ? ` from ${clock(a)} to ${clock(b)}` : '');
        return choose('Which machine?', opts, 'book {}' + tail);
      }
      return m.v === 'reserve'
        ? null
        : answer(
            'Which machine?',
            "I couldn't match a machine name.",
            list(list_machines(this.c).slice(0, 8)).map(x_ => ({ title: x_.name, sub: x_.status, link: `/machines/${x_.id}` })),
          );
    }
    day = day || db.today();
    const mc = this.c.one('SELECT * FROM machines WHERE id=?', hit[1]);
    let warn = '';
    if (a == null) {
      slot = free_slots(this.c, hit[1], day + 'T00:00', b || 60, 1);
      [start, end] = yes(slot) ? [slot[0].start, slot[0].end] : [`${day}T10:00`, `${day}T11:00`];
      warn = "You didn't give a time, so this is the next free slot.";
    } else {
      [start, end] = [`${day}T${clock(a)}`, `${day}T${clock(Math.min(b, 1439))}`];
      hitb = clash(this.c, hit[1], start, end);
      if (yes(hitb)) {
        alt = free_slots(this.c, hit[1], start, b - a, 1);
        warn = `${hitb.who} has it from ${nice(hitb.start)}.`;
        if (yes(alt)) {
          [start, end] = [alt[0].start, alt[0].end];
          warn += ' This is the next free slot.';
        }
      }
    }
    if (mc.status === 'down') {
      alts = impact(this.c, hit[1]).alternatives;
      return answer(
        `${hit[2]} is down`,
        yes(alts) ? 'Try another machine.' : "There's no similar machine to swap to.",
        list(alts).map(x_ => ({
          title: x_.name,
          sub: 'Working',
          ask: `book ${this.c.val('SELECT code FROM machines WHERE id=?', x_.id)} on ${day}` + (a != null ? ` from ${clock(a)} to ${clock(b)}` : ''),
        })),
        { tone: 'warn' },
      );
    }
    return confirm(
      `Book ${hit[2]}`,
      [
        F('machine_id', 'Machine', 'machine', hit[1], { text: hit[2] }),
        F('start', 'From', 'datetime', start),
        F('end', 'To', 'datetime', end),
        F('project_id', 'Project', 'project', yes(project) ? project[1] : null, { text: yes(project) ? project[2] : '' }),
      ],
      'POST',
      '/api/bookings',
      'Book it',
      { text: `${nice(start)} to ${nice(end).split(', ')[1]}`, warn, speak: `Book ${hit[2]}, ${nice(start)}? ${warn}`, done: `${hit[2]} booked` },
    );
  }

  static PROBLEM =
    "(not working|isn'?t working|stopped|broken?|broke|jam(?:med|ming)?|clog(?:ged|ging)?|stuck|noise|noisy|smok(?:e|ing)|burn(?:t|ing)|spark(?:s|ing)?|leak(?:s|ing)?|fault(?:y)?|problem|issue|error|dead|overheat(?:ing|s)?|crack(?:ed)?|loose|won'?t (?:start|turn on|heat|move)|doesn'?t (?:start|heat|work|move)|shock|smell(?:s|ing)?|vibrat(?:es|ing)|damaged|kharab)";

  fault(m) {
    const [hit, others] = this.machine_in(sub(Ask.PROBLEM, ' ', this.t));
    if (!yes(hit)) {
      if (yes(others)) {
        return choose(
          'Which machine?',
          list(others).map(([_, i, n]) => ({ label: n, sub: '', code: this.c.val('SELECT code FROM machines WHERE id=?', i) })),
          `{} ${m[0]}`,
        );
      }
      return null;
    }
    const sev = search(/smok|spark|shock|burning|fire|overheat|gas/, this.t)
      ? 'safety'
      : search(/not working|isn'?t|stopped|broke|dead|won'?t|doesn'?t|jam|clog/, this.t)
        ? 'stops-work'
        : 'normal';
    const glue = new Set([...list(new Set(words(hit[2]).map(w => stem(w)))), ...list(new Set(['the', 'is', 'are', 'report', 'a', 'that']))]);
    let rest =
      list(splitWords(strip(this.raw, ' .?!')))
        .filter(w => !has(glue, stem(sub(/\W/, '', w.toLowerCase()))) && !fullMatch(/(please|hey|fab|os)/i, w))
        .join(' ') || m[0];
    rest = sub(/^(mch-\d+)\s*/i, '', rest);
    const imp = impact(this.c, hit[1]);
    let warn = sev !== 'normal' ? 'Marking this as safety or stops work takes the machine out of service.' : '';
    if (yes(imp.bookings) && sev !== 'normal') {
      warn += ` ${len(imp.bookings)} booking${len(imp.bookings) > 1 ? 's' : ''} would be affected.`;
    }
    return confirm(
      `Report a fault on ${hit[2]}`,
      [
        F('machine_id', 'Machine', 'machine', hit[1], { text: hit[2] }),
        F('title', "What's wrong", 'text', rest.slice(0, 1).toUpperCase() + rest.slice(1)),
        F('severity', 'How bad', 'choice', sev, {
          options: [
            ['minor', 'Minor'],
            ['normal', 'Needs a look'],
            ['stops-work', 'Stops work'],
            ['safety', 'Safety'],
          ],
        }),
      ],
      'POST',
      '/api/tickets',
      'Report it',
      { warn: warn.trim(), done: 'Reported. The admins know' },
    );
  }

  machine_state(m) {
    const [hit, _] = this.machine_in(m.x);
    if (!yes(hit)) {
      return null;
    }
    const mm = list_machines(this.c, 'WHERE m.id=?', hit[1])[0];
    if (mm.status === 'down') {
      return answer(`${mm.name} is down`, `${mm.tickets} open report${mm.tickets !== 1 ? 's' : ''}`, undefined, {
        link: `/machines/${mm.id}`,
        tone: 'warn',
      });
    }
    if (yes(mm.now)) {
      return answer(`${mm.name} is in use`, `${mm.now.who} has it until ${nice(mm.now.end).split(', ')[1]}`, undefined, {
        link: `/machines/${mm.id}`,
      });
    }
    const text = yes(mm.next) ? `Next booking ${nice(mm.next.start)} by ${mm.next.who}` : 'No bookings coming up';
    const r = answer(`${mm.name} is free` + (mm.status === 'limited' ? ', with limits' : ''), text, undefined, { link: `/machines/${mm.id}` });
    r.more = [{ label: 'Book it', ask: `book ${mm.code}` }];
    return r;
  }

  care(..._) {
    const ps = due_plans(this.c);
    return answer(
      yes(ps) ? `${len(ps)} maintenance job${len(ps) !== 1 ? 's' : ''} due` : 'No maintenance due this week',
      '',
      list(ps).map(p => ({ title: p.title, sub: p.machine, badge: p.state, link: `/machines/${p.machine_id}` })),
      {
        link: '/machines/care',
        speak: yes(ps)
          ? `${len(ps)} due. ` +
            list(ps.slice(0, 3))
              .map(p => `${p.title} on ${p.machine}`)
              .join(', ')
          : null,
      },
    );
  }

  down(..._) {
    const ms = list_machines(this.c).filter(x => ['down', 'limited'].includes(x.status) || yes(x.tickets));
    return answer(
      yes(ms) ? `${len(ms)} machine${len(ms) !== 1 ? 's' : ''} need attention` : 'Every machine is working',
      '',
      list(ms).map(x => ({
        title: x.name,
        sub: `${x.tickets} open report${x.tickets !== 1 ? 's' : ''}`,
        badge: x.status,
        link: `/machines/${x.id}`,
      })),
      { link: '/machines' },
    );
  }

  ready(m) {
    const [due, x] = find_date(m.x);
    const [p, others] = this.best('projects', sub(/\b(project|ready|build|good to go|is)\b/, ' ', x), 0.6, 0);
    if (!yes(p)) {
      return null;
    }
    const r = ready(this.c, p[1]);
    const rows = list(r.checks).map(k => ({
      title: k.title,
      sub: k.detail,
      badge: yes(k.ok) ? 'ok' : k.ok === false ? 'fix' : 'check',
      link: k.link || `/projects/${p[1]}`,
    }));
    const res = answer(`${p[2]}: ${r.verdict.toLowerCase()}`, '', rows, {
      link: `/projects/${p[1]}`,
      tone: r.verdict === 'Not ready' ? 'warn' : '',
      speak:
        `${p[2]} is ${r.verdict.toLowerCase()}. ` +
        list(r.checks)
          .filter(k => k.ok === false)
          .map(k => `${k.title}: ${k.detail}`)
          .join('. '),
    });
    res.actions = list(r.checks)
      .filter(k => k.action && yes(r.editable))
      .map(k => ({ ...k.action, project_id: p[1] }));
    return res;
  }

  stuck(..._) {
    const rows = portfolio(this.c)
      .list.filter(g => ['risk', 'watch'].includes(g.health.state))
      .map(g => ({ title: g.name, sub: g.health.why.slice(0, 3).map(w => w.text).join('; '), badge: g.health.state === 'risk' ? 'at risk' : 'watch', link: `/programs/${g.id}` }));
    rows.push(...project_rows(this.c, "WHERE p.status='active'")
      .filter(p => ['risk', 'watch'].includes(p.health.state))
      .map(p => ({ title: p.name, sub: list(p.health.why).join('; '), badge: 'project', link: `/projects/${p.id}` })));
    rows.push(
      ...task_rows(this.c, "WHERE t.status='blocked'").map(t => ({
        title: t.title,
        sub: `${t.assignee || 'Nobody'} · ${t.blocked}`,
        badge: 'blocked',
        link: t.project_id ? `/projects/${t.project_id}` : '/me',
      })),
    );
    rows.push(
      ...list_machines(this.c)
        .filter(x => x.status === 'down')
        .map(x => ({ title: x.name, sub: 'Machine down', badge: 'down', link: `/machines/${x.id}` })),
    );
    return answer(yes(rows) ? `${len(rows)} thing${len(rows) !== 1 ? 's' : ''} need a push` : 'Nothing is stuck', '', rows, {
      link: '/projects',
      speak: yes(rows)
        ? `${len(rows)} things need a push. ` +
          list(rows.slice(0, 3))
            .map(r => `${r.title}: ${r.sub}`)
            .join('. ')
        : null,
    });
  }

  add_task(m) {
    let project, u, _;
    let [due, x] = find_date(m.x);
    [x, project] = this.split(x, ['to', 'for', 'in', 'on']);
    let who = null;
    const mm = search(/\b(?:for|to|assign(?:ed)? to) ([a-z.]+)$/, x);
    if (yes(mm)) {
      [u, _] = this.best('users', mm[1], 0.8, 0);
      if (yes(u)) {
        [who, x] = [u, x.slice(0, mm.start()).trim()];
      }
    }
    x = sub(/^(to|that|:)\s*/, '', strip(x, ' :,-'));
    if (!yes(x)) {
      return null;
    }
    const prog = yes(project) ? null : [...findIter(/\b(?:for|to|in|on)\b/, x)].reverse().map(cut => [cut, this.program_in(x.slice(cut.end()))]).find(z => z[1]);
    if (prog) x = x.slice(0, prog[0].start()).trim();
    const intern = this.c.user.role === 'intern';
    const [uid, uname] = yes(who) && !yes(intern) ? [who[1], who[2]] : [this.c.user.id, this.c.user.name];
    return confirm(
      'Add a task',
      [
        F('title', 'Task', 'text', x.slice(0, 1).toUpperCase() + x.slice(1)),
        F('assignee_id', 'For', 'user', uid, { text: uname }),
        F('due', 'Due', 'date', due),
        ...(prog ? [] : [F('project_id', 'Project', 'project', yes(project) ? project[1] : null, { text: yes(project) ? project[2] : '' })]),
      ],
      'POST',
      '/api/tasks',
      'Add task',
      { ...(prog ? { body: { program_id: prog[1][1] }, text: `For ${prog[1][2]}` } : {}), speak: `Task: ${x}, for ${uname}${yes(due) ? ', due ' + due : ''}?`, done: 'Task added' },
    );
  }

  finish_task(m) {
    const ts = task_rows(this.c, "WHERE t.assignee_id=? AND t.status<>'done'", this.c.user.id);
    const hit = new Matcher(list(ts).map(t => [t.id, t.title, ''])).find(m.x, 3, 0.6);
    if (!yes(hit)) {
      return null;
    }
    return confirm(`Mark “${hit[0][2]}” done`, [], 'PATCH', `/api/tasks/${hit[0][1]}`, 'Mark done', {
      body: { status: 'done' },
      done: 'Nice. Task done',
    });
  }

  my_tasks(..._) {
    const ts = task_rows(this.c, "WHERE t.assignee_id=? AND t.status<>'done'", this.c.user.id);
    return answer(
      yes(ts) ? `You have ${len(ts)} task${len(ts) !== 1 ? 's' : ''}` : 'No tasks for you',
      '',
      list(ts).map(t => ({
        title: t.title,
        sub: [t.project, t.due ? `due ${t.due}` : ''].filter(Boolean).join(' · '),
        badge: t.late ? 'late' : t.status,
        link: t.project_id ? `/projects/${t.project_id}` : '/me',
      })),
      {
        link: '/me',
        speak: yes(ts)
          ? `You have ${len(ts)}. ` +
            list(ts.slice(0, 4))
              .map(t => t.title)
              .join('. ')
          : null,
      },
    );
  }

  project_status(m) {
    const prog = this.program_status(m);
    if (prog) return prog;
    const [p, _] = this.best('projects', sub(/\b(project|the|going|doing|on|with|of)\b/, ' ', m.x), 0.62, 0);
    if (!yes(p)) {
      return null;
    }
    const r = project_rows(this.c, 'WHERE p.id=?', p[1])[0];
    const h = r.health;
    const head = `${r.name}: ${h.state === 'good' ? 'on track' : h.state === 'watch' ? 'needs watching' : h.state === 'risk' ? 'at risk' : r.status}`;
    const res = answer(head, list(h.why).join('; ') || `${r.tasks_done} of ${r.tasks} tasks done` + (r.due ? `, due ${r.due}` : ''), undefined, {
      link: `/projects/${p[1]}`,
    });
    res.more = [{ label: 'Is it ready?', ask: `is ${r.code} ready` }];
    return res;
  }

  sessions(m) {
    const [day, _] = find_date(this.t);
    const a = day || db.today();
    const z = yes(day) || has(this.t, 'today') ? a : Day.today().plus(span.days(7)).iso();
    const rows = meet_rows(this.c, "WHERE m.start>=? AND m.start<=? AND m.status<>'cancelled' ORDER BY m.start", a, z + 'T23:59');
    return answer(
      yes(rows) ? `${len(rows)} session${len(rows) !== 1 ? 's' : ''}` : 'No sessions planned',
      '',
      list(rows).map(r => ({
        title: r.title,
        sub: `${nice(r.start)} · ${r.trainer || 'no trainer yet'} · ${r.program}`,
        link: `/programs/${r.program_id}`,
      })),
      { link: '/programs' },
    );
  }

  quiet(..._) {
    const rows = people_rows(this.c, "WHERE p.status IN('enrolled','active')").filter(p => p.stalled);
    return answer(
      yes(rows) ? `${len(rows)} gone quiet` : 'Everyone has been active',
      '',
      list(rows).map(p => ({ title: p.name, sub: `${p.mentor || 'No mentor'} · quiet ${p.quiet} days`, link: `/programs/${p.program_id}` })),
      { link: '/programs' },
    );
  }

  idea(m) {
    if (!can(this.c.user, 'venture.edit')) {
      return answer('Tell a trainer', 'Trainers and admins capture ideas in the incubation pipeline.');
    }
    return confirm(
      'Capture an idea',
      [
        F('name', 'Idea', 'text', m.x.slice(0, 1).toUpperCase() + m.x.slice(1)),
        F('contact', 'Whose idea', 'text', ''),
        F('problem', 'Problem it solves', 'long', ''),
      ],
      'POST',
      '/api/ventures',
      'Save idea',
      { done: 'Idea saved as a prospect' },
    );
  }

  pipeline(..._) {
    if (!can(this.c.user, 'venture.view')) {
      return null;
    }
    const vs = this.c.all("SELECT * FROM ventures WHERE stage<>'parked' ORDER BY entered").map(v => venture_view(this.c, v));
    return answer(
      `${len(vs)} idea${len(vs) !== 1 ? 's' : ''} in the pipeline`,
      '',
      list(vs).map(v => ({ title: v.name, sub: v.advice, badge: v.stage, link: `/ventures/${v.id}` })),
      { link: '/ventures' },
    );
  }

  learn(m) {
    const pages = search_pages(this.c, m.x);
    const projects = this.match('projects', m.x, 0.6, 3).map(([_, i, n]) => ({ title: n, sub: 'Project', link: `/projects/${i}` }));
    if (!yes(pages) && !yes(projects)) {
      return answer('Nothing written about that yet', 'If you work it out, add a lesson so the next person finds it.', [
        { title: 'Write a lesson', sub: 'Library', link: '/library?new=lesson' },
      ]);
    }
    return answer(`${len(pages) + len(projects)} to read`, '', [
      ...list(pages).map(p => ({ title: p.title, sub: p.sub, link: p.link })),
      ...list(projects),
    ]);
  }

  brief(..._) {
    const d = today(this.c);
    const rows = list(d.alerts).map(a => ({ title: a.text, sub: a.why, link: a.link, badge: { danger: 'urgent', warn: 'soon' }[a.level] ?? '' }));
    rows.push(...list(d.meets).map(m => ({ title: m.title, sub: `Session, ${m.start.slice(11, 16)}`, link: `/programs/${m.program_id}` })));
    const n = (k, w) => `${len(d[k])} ${w}${len(d[k]) !== 1 ? 's' : ''}`;
    return answer(`${n('tasks', 'task')}, ${n('meets', 'session')}, ${n('bookings', 'booking')} today`, '', rows, {
      link: '/',
      speak:
        `You have ${len(d.tasks)} tasks. ` +
        list(d.alerts.slice(0, 4))
          .map(a => a.text)
          .join('. '),
    });
  }

  report(..._) {
    return can(this.c.user, 'report') ? answer('Weekly report', "Built from this week's records.", undefined, { link: '/reports' }) : null;
  }
  // -------------------------------------------------------------- programs
  cash(n) {
    return (db.settings(this.c).currency || '') + Math.round(n || 0).toLocaleString('en-IN');
  }
  /** The program a phrase names, unless a project fits clearly better. */
  program_in(text) {
    const x = sub(/\b(program(?:me)?|cohort|the|our|going|doing|on|with|of|for|in|so far|right now)\b/, ' ', text).trim();
    if (!x) return null;
    const [g] = this.best('programs', x, 0.6, 0);
    if (!g) return null;
    const [p] = this.best('projects', x, 0.6, 0);
    return p && p[0] > g[0] ? null : g;
  }
  the_program(text) {
    const g = this.program_in(text || '');
    return g ? this.c.one('SELECT * FROM programs WHERE id=?', g[1]) : null;
  }
  portfolio(..._) {
    const d = portfolio(this.c), on = d.list.filter(g => g.status === 'active'), sick = on.filter(g => g.health.state !== 'good');
    const word = { good: 'on track', watch: 'watch', risk: 'at risk' };
    return answer(`${on.length} program${on.length === 1 ? '' : 's'} running${sick.length ? `, ${sick.length} need${sick.length === 1 ? 's' : ''} a look` : ', all on track'}`, `${d.totals.learners} learners active, ${d.week.length} session${d.week.length === 1 ? '' : 's'} in the next week.`,
      on.map(g => ({ title: g.name, sub: g.health.why[0]?.text || `${g.counts.active} learners`, badge: word[g.health.state], link: `/programs/${g.id}` })), { link: '/programs' });
  }
  program_status(m) {
    const g = this.the_program(m.x);
    if (!g) return null;
    const x = look(this.c, g), h = x.health, word = { good: 'on track', watch: 'needs watching', risk: 'at risk' }[h.state] || g.status, now = x.phases.find(p => p.state === 'late' || p.state === 'now');
    const rows = h.why.slice(0, 5).map(w => ({ title: w.text, sub: '', link: `/programs/${g.id}${w.tab ? '/' + w.tab : ''}` }));
    return answer(`${g.name}: ${word}`, [g.status === 'closed' ? `${x.counts.completed} finished` : `${x.counts.active} active learner${x.counts.active === 1 ? '' : 's'}`, x.counts.attendance !== null && `${x.counts.attendance}% attendance`, now && `now in “${now.title}”`, x.update && `last update: ${x.update.done.replace(/\.+$/, '')}`].filter(Boolean).join('. ') + '.', rows, { link: `/programs/${g.id}`, more: can(this.c.user, 'report') ? [{ label: 'Goals', ask: `goals for ${g.name}` }] : [] });
  }
  goals(m) {
    const one = m.x ? this.the_program(m.x) : null, list = portfolio(this.c).list.filter(g => (one ? g.id === one.id : g.status === 'active'));
    const rows = list.flatMap(g => g.goals.map(o => ({ title: o.title, sub: `${g.name} · ${o.now} of ${o.target}${o.unit === '%' ? '%' : ''}`, badge: { met: 'met', on: 'on pace', behind: 'behind', early: 'early', missed: 'missed' }[o.state], link: `/programs/${g.id}/impact`, bad: o.state === 'behind' })));
    rows.sort((a, b) => b.bad - a.bad);
    const n = rows.filter(r => r.bad).length;
    return answer(rows.length ? (n ? `${n} goal${n === 1 ? '' : 's'} behind pace` : 'No goals are behind') : 'No goals set yet', one ? one.name : '', rows.slice(0, 12), { link: one ? `/programs/${one.id}/impact` : '/programs' });
  }
  money(m) {
    if (!can(this.c.user, 'report')) return null;
    const one = m.x ? this.the_program(m.x) : null, list = portfolio(this.c).list.filter(g => (one ? g.id === one.id : g.status === 'active' && g.money.budget !== null));
    if (one && list[0].money.budget === null) return answer(`No budget set for ${one.name}`, `${this.cash(list[0].money.spent)} spent so far.`, [], { link: `/programs/${one.id}/impact` });
    return answer(one ? `${this.cash(list[0].money.left)} left` : 'Budgets', one ? `${one.name}: ${this.cash(list[0].money.spent)} of ${this.cash(list[0].money.budget)} used.` : '', list.map(g => ({ title: g.name, sub: `${this.cash(g.money.spent)} of ${this.cash(g.money.budget)} used`, badge: g.money.left < 0 ? 'over' : `${this.cash(g.money.left)} left`, link: `/programs/${g.id}/impact` })), { link: one ? `/programs/${one.id}/impact` : '/programs' });
  }
  open_items(m) {
    if (!can(this.c.user, 'report')) return null;
    const kind = /decision|decide/.test(this.t) ? 'decision' : /issue/.test(this.t) ? 'issue' : 'risk', rows = risk_rows(this.c, "WHERE r.closed_at IS NULL AND g.status<>'closed' AND r.kind=?", kind);
    return answer(rows.length ? `${rows.length} ${kind}${rows.length === 1 ? '' : 's'} open` : `No open ${kind}s`, '', rows.map(r => ({ title: r.title, sub: `${r.program} · ${r.owner || 'nobody'}${r.due ? ' · ' + nice(r.due) : ''}`, badge: r.late ? 'overdue' : r.level, link: `/programs/${r.program_id}/risks` })), { link: '/programs/risks' });
  }
  add_risk(m) {
    if (!can(this.c.user, 'program.run')) return answer('Tell a trainer', 'Trainers and admins keep the list of risks and decisions.');
    let [due, x] = find_date(m.x), g = null;
    for (const cut of [...findIter(/\b(?:for|in|on)\b/, x)].reverse()) { g = this.program_in(x.slice(cut.end())); if (g) { x = x.slice(0, cut.start()).trim(); break; } }
    if (!g) { const list = this.c.all("SELECT id,name FROM programs WHERE status='active'"); g = list.length === 1 ? [1, list[0].id, list[0].name] : null; }
    x = strip(x, ' :,-');
    if (!x) return null;
    if (!g) return answer('Which program?', 'Say it again with the program at the end.', this.c.all("SELECT id,name FROM programs WHERE status='active' ORDER BY name LIMIT 6").map(p => ({ title: p.name, sub: '', ask: `add ${m.kind} ${x} for ${p.name}` })));
    return confirm(m.kind === 'decision' ? 'Ask for a decision' : `Log ${m.kind === 'issue' ? 'an issue' : 'a risk'}`, [F('title', 'What is it', 'text', x[0].toUpperCase() + x.slice(1)), F('due', m.kind === 'decision' ? 'Decide by' : 'Look again on', 'date', due)], 'POST', `/api/programs/${g[1]}/risks`, 'Add it', { body: { kind: m.kind }, text: `For ${g[2]}`, done: 'Added to the log' });
  }
  learners(m) {
    const one = m.x ? this.the_program(m.x) : null, d = portfolio(this.c), list = d.list.filter(g => (one ? g.id === one.id : g.status === 'active')), n = list.reduce((t, g) => t + g.counts.active, 0), wait = list.reduce((t, g) => t + g.counts.enquiries, 0);
    return answer(`${n} active learner${n === 1 ? '' : 's'}`, [one?.name, wait && `${wait} waiting to join`].filter(Boolean).join('. '), list.map(g => ({ title: g.name, sub: `${g.counts.completed} finished, ${g.counts.enquiries} waiting`, badge: String(g.counts.active), link: `/programs/${g.id}/people` })), { link: one ? `/programs/${one.id}/people` : '/people' });
  }
  impact(..._) {
    return can(this.c.user, 'report') ? answer('Impact report', 'People reached, hours, goals and money, ready to print or share.', undefined, { link: '/impact' }) : null;
  }
  new_program(m) {
    return can(this.c.user, 'program.edit') ? { kind: 'go', title: 'Opening a new program', link: '/programs?new=' + encodeURIComponent((m.x || '').trim()), speak: '' } : answer('Ask an admin', 'Admins and the lead create programs.');
  }

  checks(..._) {
    const ks = checklists(this.c);
    return answer(
      'Checklists',
      '',
      list(ks).map(k => ({
        title: k.title,
        sub: `${len(k.ticks)} of ${len(k.steps)} ticked`,
        badge: yes(k.done_at) ? 'done' : k.cadence,
        link: '/checklists',
      })),
      { link: '/checklists' },
    );
  }

  static GO = {
    home: '/',
    portfolio: '/programs',
    timeline: '/programs/timeline',
    risks: '/programs/risks',
    decisions: '/programs/risks',
    people: '/people',
    learners: '/people',
    mentors: '/people/mentors',
    partners: '/people/partners',
    impact: '/impact',
    resources: '/resources',
    today: '/',
    stock: '/stock',
    inventory: '/stock',
    items: '/stock',
    machines: '/machines',
    calendar: '/calendar',
    projects: '/projects',
    programs: '/programs',
    programmes: '/programs',
    ideas: '/ventures',
    incubation: '/ventures',
    library: '/library',
    team: '/team',
    reports: '/reports',
    report: '/reports',
    buying: '/buying',
    purchases: '/buying',
    requests: '/buying',
    settings: '/settings',
    kits: '/kits',
    labels: '/labels',
    places: '/places',
    checklists: '/checklists',
    loans: '/stock/loans',
    tasks: '/tasks',
  };

  go(m) {
    let h, _;
    const w = m.x.trim();
    if (has(Ask.GO, w)) {
      return { kind: 'go', title: `Opening ${w}`, link: Ask.GO[w], speak: '' };
    }
    for (const [table, link] of [
      ['programs', '/programs/'],
      ['projects', '/projects/'],
      ['machines', '/machines/'],
      ['items', '/items/'],
      ['kits', '/kits/'],
    ]) {
      [h, _] = this.best(table, w, 0.8, 0);
      if (yes(h)) {
        return { kind: 'go', title: `Opening ${h[2]}`, link: `${link}${h[1]}`, speak: '' };
      }
    }
    return null;
  }

  code(m) {
    let r;
    for (const [table, link] of [
      ['items', '/items/'],
      ['machines', '/machines/'],
      ['projects', '/projects/'],
      ['kits', '/kits/'],
    ]) {
      r = this.c.one(`SELECT id,name FROM ${table} WHERE code=?`, this.t.toUpperCase().replaceAll(' ', '-'));
      if (yes(r)) {
        return { kind: 'go', title: r.name, link: `${link}${r.id}`, speak: '' };
      }
    }
  }
}

const PROGRAMS = '(?:programs?|programmes?|portfolio|cohorts?)';
export const INTENTS = [
  ['^(help|what can (you|i) (do|say|ask).*|\\?)$', Ask.prototype.help],
  ['^[a-z]{3}[- ]\\d{3,5}$', Ask.prototype.code],
  [`^(?:how are|how's|how is|status of|show|list|update on)?\\s*(?:all |the |our |my )*${PROGRAMS}(?: (?:doing|going|status|health|today|this week))*$`, Ask.prototype.portfolio],
  ['^(?:new|start|create|add|set up)(?: an?)? (?:new )?(?:program(?:me)?|cohort)\\b[: ]*(?:called |named )?(?<x>.*)$', Ask.prototype.new_program],
  ['^(?:add|log|new|raise|note|flag)(?: an?| the)?(?: new)? (?<kind>risk|issue|decision)\\b[: ]*(?:that |about )?(?<x>.+)$', Ask.prototype.add_risk],
  ['^(?:(?:what|which|any|show|list|open|all)(?: the| our| are the| are)? )*(?:open )?(?:risks?|issues?|decisions?)(?: (?:are |do we have )?(?:open|waiting|pending|due|left))?(?: (?:to|for) (?:me|us|make))?$|\\bwhat (?:do|should) (?:i|we) (?:need to )?decide\\b', Ask.prototype.open_items],
  ['^(?!(?:took|take|add|use|used|return|need|book|bought)\\b).*\\b(?:goals?|targets?|kpis?|on pace)\\b(?:.*?\\b(?:for|of|in) (?<x>.+)|.*)$', Ask.prototype.goals],
  ['^(?!(?:took|take|add|use|used|return|need|book|bought)\\b).*\\b(?:budgets?|money left|how much (?:money )?(?:have we )?spent)\\b(?:.*?\\b(?:for|of|in|on) (?<x>.+)|.*)$', Ask.prototype.money],
  ['^(?:how many |our |all |the )*(?:learners|students|people|participants|mentees|kids|children)\\b(?:.*?\\b(?:in|for|on) (?<x>.+)|.*)$', Ask.prototype.learners],
  ['\\b(?:impact report|our impact|impact so far|donor report|funder report)\\b', Ask.prototype.impact],
  ['^(?:open|go to|show me the|show|take me to) (?<x>.+)$', Ask.prototype.go],
  ['\\b(?:new|log an?|capture an?|add an?) (?:idea|venture|prospect)\\b[: ]*(?<x>.+)$', Ask.prototype.idea],
  ['^(?:add|create|new|make)(?: an?| the)? (?:task|to ?do|reminder)\\b[: ]*(?<x>.+)$', Ask.prototype.add_task],
  ['^(?:remind (?:me|us) (?:to )?|(?<_>assign) )(?<x>.+)$', Ask.prototype.add_task],
  [
    '^(?:i (?:have )?)?(?:finished|completed|done with|mark(?:ed)?)(?: as)?(?: done)? (?<x>.+?)(?: (?:as )?(?:done|complete))?$',
    Ask.prototype.finish_task,
  ],
  ['\\b(maintenance|servic(?:e|ing) due|service is due|care (?:is )?due)\\b', Ask.prototype.care],
  [
    '\\b(?:running low|low (?:on )?stock|low stock|stock low|reorder|re-order|out of stock|need to (?:buy|order)|to buy|shopping list|khatam)\\b',
    Ask.prototype.low,
  ],
  ['\\boverdue\\b|\\bnot returned\\b|\\blate returns?\\b', Ask.prototype.overdue],
  ['\\bwho (?:has|have|took|borrowed)(?: got)? (?<x>.+)$', Ask.prototype.who_has],
  ['\\bwhat (?:do i have|have i (?:got|taken|borrowed))|\\bmy (?:loans|returns|borrowed)', Ask.prototype.my_loans],
  [
    "\\b(?:stuck|at risk|behind schedule|what'?s blocked|which .*blocked|blockers|delayed)\\b(?!.*\\b(?:printer|cutter|drill|machine)\\b)",
    Ask.prototype.stuck,
  ],
  ['\\bmy (?:tasks|to ?dos?|work)\\b|\\bwhat (?:should|do) i (?:have to )?do\\b', Ask.prototype.my_tasks],
  ["\\b(?:weekly report|this week'?s report|report for (?:this|the) week|make a report)\\b", Ask.prototype.report],
  ["^(?:brief(?: me)?|good morning|what'?s (?:up|on|happening)(?: today)?|today|summary|what'?s today)$", Ask.prototype.brief],
  ['\\b(?:checklists?|opening (?:the lab|list)|closing (?:the lab|list))\\b', Ask.prototype.checks],
  ["\\b(?:gone quiet|inactive (?:learners|students)|quiet learners|who hasn'?t (?:come|been))\\b", Ask.prototype.quiet],
  ['\\b(?:pipeline|incubation|(?:show|our) (?:ideas|ventures|prospects))\\b', Ask.prototype.pipeline],
  [
    "\\b(?:sessions?|workshops?|class(?:es)?)\\b.*\\b(?:today|tomorrow|week|next|planned|coming)\\b|\\b(?:today|tomorrow)'?s? (?:sessions?|workshops?|class(?:es)?)\\b|\\bwho'?s in\\b",
    Ask.prototype.sessions,
  ],
  [
    '^(?:can|could|do) we (?:run|do|make|have enough for|have (?:parts|material|stuff) for) (?<x>.+?) (?:for|with) (?<n>\\d+)\\b',
    Ask.prototype.kit_check,
  ],
  ['\\b(?:which|what|any) machines? (?:is|are)? ?(?:down|broken|not working)\\b|^machine status$', Ask.prototype.down],
  ['^(?<v>book|reserve|schedule) (?<x>.+)$', Ask.prototype.book],
  ['^(?:is|are|get|check(?: if| whether)?) (?<x>.+? (?:is )?(?:ready|good to go)\\b.*)$', Ask.prototype.ready],
  [
    "^(?:do we have (?:everything|the parts|parts|all (?:the )?parts|(?:the )?material) for|can we (?:start|build)|what'?s missing (?:for|in)) (?<x>.+)$",
    Ask.prototype.ready,
  ],
  [
    "^(?<v>took|take|taking|taken|use|using|used|issue|issued|grab|grabbed|borrow|borrowed|borrowing|lend|loan|check out|picked up|pick up|need|i need|i took|i have taken|i am taking|i'm taking|i used|i borrowed|i am using|i'm using|i have used|i have borrowed|give me|liya|le liya) (?<x>.+)$",
    Ask.prototype.take,
  ],
  [
    '^(?:i )?(?:am )?(?:return|returned|returning|give back|gave back|put back|putting back|bring back|brought back)(?: (?<x>.+))?$',
    function (m) {
      return this.give_back({ x: m.x || '' });
    },
  ],
  ['\\b' + Ask.PROBLEM, Ask.prototype.fault],
  ['^(?:report|log)(?: a)? (?:fault|problem|issue) (?:on|with|in) (.+)', Ask.prototype.fault],
  ['^(?:i )?(?:add|added|restock|restocked|received|receive|got|bought|put) (?<x>.+)$', Ask.prototype.restock],
  ['^(?:is|are) (?<x>.+?) (?:free|available|working|busy|in use|booked|down|up)\\b', Ask.prototype.machine_state],
  [
    '^(?:how do (?:i|we|you)|how to|show me how to|sop for|procedure for|guide (?:for|to)|instructions for|have we (?:ever )?(?:built|made|done)(?: something like)?|lessons? (?:on|about|from)) (?<x>.+)$',
    Ask.prototype.learn,
  ],
  ["^(?:how(?:'s| is)|status of|what(?:'s| is) the status of|update on) (?<x>.+)$", Ask.prototype.project_status],
  [
    "^(?:where(?:'s| is| are|'re)?|how (?:many|much)|do we have(?: any)?|have we got|find|locate|any|count of|stock of|is there(?: any)?|are there(?: any)?) (?<x>.+)$",
    Ask.prototype.find_item,
  ],
  ['^(?<x>.+?) (?:kaha|kahan|kidhar|kitna|kitne|kitni)(?: hai| hain| he)?$', Ask.prototype.find_item],
  ['^(?:kitna|kitne|kitni) (?<x>.+?)(?: hai| hain| he)?$', Ask.prototype.find_item],
];

export function ask(c) {
  const text = c.text('text', 'Question', { max: 300 });
  const out = new Ask(c, text).run();
  out.heard = text;
  return out;
}
api('POST', '/api/ask', 'view', ask);
