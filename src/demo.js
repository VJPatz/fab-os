// A made-up lab for trying Fab OS and for the public demo. No real people or stock.
import * as db from './db.js';
import { can, hash_pw } from './core.js';
import { yes, list, has, str, zip, range, span, Stamp } from './util.js';
import * as library from './library.js';
import * as machines from './machines.js';
import * as stock from './stock.js';
import * as team from './team.js';
import * as work from './work.js';
import * as pgm from './programs.js';

export const PASSWORD = 'workshop-demo-2027';
export function build(c) {
  let id_, r, tp, t_, m, q, ts, ln, v;
  let seed = 7;
  const rnd = {
    random: () => (seed = (seed * 48271) % 2147483647) / 2147483647,
    randint: (a, b) => a + Math.floor(rnd.random() * (b - a + 1)),
    choice: a => a[Math.floor(rnd.random() * a.length)],
  };
  const now = Stamp.now().with({ second: 0, microsecond: 0 });
  const day = n => now.plus(span.days(n)).date().iso();
  const act = (user, fn, body = null, kw = {}) => {
    [c.user, c.body] = [users[user], body || {}];
    return fn(c, ...Object.values(kw));
  };
  const pw = hash_pw(PASSWORD);
  const users = {};
  for (const [i, [u, n, r, s]] of [
    ['asha', 'Asha Rao', 'lead', 'program design, school partnerships, policy'],
    ['kabir', 'Kabir Sen', 'admin', 'electronics, embedded systems, 3d printing'],
    ['meera', 'Meera Iyer', 'trainer', 'arduino, robotics, iot, sensors'],
    ['rohan', 'Rohan Das', 'trainer', 'edge ai, python, cad, laser cutting'],
    ['dev', 'Dev Nair', 'intern', 'soldering, 3d printing'],
  ].map((x, i) => [i, x])) {
    id_ = c.insert('users', { name: n, username: u, role: r, skills: s, color: i, pw, created: db.now() });
    users[u] = c.one('SELECT * FROM users WHERE id=?', id_);
  }
  c.user = users.asha;
  c.run("UPDATE meta SET value='Fab-Space' WHERE key='lab_name'");
  team.starter(c);
  const L = {};
  for (const [n, z] of [
    ['Blue drawers', 'Drawer units'],
    ['Yellow drawers', 'Drawer units'],
    ['Cupboard 1', 'Cupboards'],
    ['Cupboard 2', 'Cupboards'],
    ['Woodworking bench', 'Benches'],
    ['Printer table', 'Benches'],
    ['Laser room', 'Rooms'],
    ['Solder bench', 'Benches'],
  ]) {
    L[n] = act('kabir', stock.location_add, { name: n, zone: z }).id;
  }
  const I = {};
  for (const [n, k, cat, q, place, b, mn, cost, al] of [
    ['Arduino Uno', 'component', 'Electronics', 38, 'Blue drawers', '13', 15, 480, 'uno board'],
    ['ESP32 dev board', 'component', 'Electronics', 14, 'Blue drawers', '13', 10, 390, 'esp'],
    ['Servo motor SG90', 'component', 'Electronics', 22, 'Blue drawers', '28', 12, 95, 'micro servo'],
    ['Servo motor MG995', 'component', 'Electronics', 6, 'Blue drawers', '28', 4, 320, 'big servo'],
    ['Ultrasonic sensor HC-SR04', 'component', 'Electronics', 19, 'Blue drawers', '27', 10, 60, 'distance sensor'],
    ['IR sensor module', 'component', 'Electronics', 9, 'Blue drawers', '27', 12, 35, 'line sensor'],
    ['Motor driver L298N', 'component', 'Electronics', 11, 'Blue drawers', '32', 6, 130, ''],
    ['BO motor 100 RPM', 'component', 'Robotics', 44, 'Blue drawers', '30', 20, 45, 'yellow motor'],
    ['Robot wheel', 'component', 'Robotics', 60, 'Blue drawers', '4', 24, 20, 'wheels'],
    ['Castor wheel', 'component', 'Robotics', 3, 'Blue drawers', '8', 10, 25, ''],
    ['Jumper wires M-M', 'consumable', 'Electronics', 420, 'Blue drawers', '22', 150, 2, 'dupont wire'],
    ['Breadboard 400 pin', 'component', 'Electronics', 51, 'Blue drawers', '17', 20, 55, ''],
    ['Red LED 5mm', 'consumable', 'Electronics', 640, 'Yellow drawers', '3', 200, 1, ''],
    ['220 ohm resistor', 'consumable', 'Electronics', null, 'Yellow drawers', '38', 0, 1, ''],
    ['10k ohm resistor', 'consumable', 'Electronics', 900, 'Yellow drawers', '39', 200, 1, ''],
    ['Coin cell CR2032', 'consumable', 'Electronics', 34, 'Yellow drawers', '11', 60, 12, 'button battery'],
    ['Li-ion cell 18650', 'component', 'Electronics', 16, 'Cupboard 1', '', 8, 140, ''],
    ['PLA filament black', 'consumable', '3D printing', 3, 'Printer table', '', 2, 1150, ''],
    ['PLA filament white', 'consumable', '3D printing', 1, 'Printer table', '', 2, 1150, ''],
    ['3 mm plywood sheet', 'consumable', 'Woodworking', 26, 'Laser room', '', 10, 85, 'ply'],
    ['3 mm acrylic sheet', 'consumable', 'Woodworking', 9, 'Laser room', '', 6, 210, ''],
    ['Digital multimeter', 'tool', 'Electronics', 12, 'Cupboard 2', '', 0, 650, 'dmm'],
    ['Soldering iron', 'tool', 'Electronics', 15, 'Solder bench', '', 0, 550, ''],
    ['Claw hammer', 'tool', 'Woodworking', 10, 'Woodworking bench', '', 0, 280, ''],
    ['Digital caliper', 'tool', 'Woodworking', 4, 'Woodworking bench', '', 0, 900, 'vernier'],
    ['Safety glasses', 'tool', 'Safety', 30, 'Cupboard 2', '', 0, 90, 'goggles'],
    ['Felt sheet', 'consumable', 'STEM', 70, 'Cupboard 1', '', 30, 15, ''],
    ['Isopropyl alcohol 500 ml', 'consumable', 'Consumables', 2, 'Cupboard 2', '', 1, 260, 'ipa'],
  ]) {
    r = act('kabir', stock.item_add, {
      name: n,
      kind: k,
      category: cat,
      qty: q,
      location_id: L[place],
      bin: yes(b) ? `no. ${b}` : '',
      min_qty: mn,
      cost,
      aliases: al,
      hazard: has(n, '18650') ? 'Lithium battery' : has(n, 'alcohol') ? 'Chemical' : '',
    });
    I[n] = r.id;
  }
  const M = {};
  for (const [n, t, place, hrs, al] of [
    ['Bench printer A', '3d-printer', 'Printer table', 412, 'printer 1, 3d printer'],
    ['Bench printer B', '3d-printer', 'Printer table', 268, 'printer 2, 3d printer'],
    ['Laser cutter 60W', 'laser', 'Laser room', 156, 'laser'],
    ['Drill press', 'drill', 'Woodworking bench', 84, 'drill'],
    ['Desktop CNC', 'cnc', 'Woodworking bench', 41, 'router'],
  ]) {
    tp = machines.TEMPLATES[t];
    M[n] = act('kabir', machines.machine_add, {
      name: n,
      template: t,
      type: tp.type,
      safety: tp.safety,
      induction: tp.induction,
      location_id: L[place],
      hours: hrs,
      aliases: al,
    }).id;
  }
  for (const [u, ms] of Object.entries({ kabir: [...list(M)], rohan: ['Laser cutter 60W', 'Drill press', 'Desktop CNC'], meera: ['Drill press'] })) {
    for (const m of list(ms)) {
      act('asha', machines.induct, { user_id: users[u].id }, { id: M[m] });
    }
  }
  act('asha', machines.induct, { user_id: users.dev.id }, { id: M['Drill press'] });
  c.run("UPDATE plans SET last_done=? WHERE machine_id=? AND title LIKE 'Clean the lens%'", day(-10), M['Laser cutter 60W']);
  c.run("UPDATE plans SET last_done=? WHERE machine_id=? AND title LIKE 'Clean the bed%'", day(-3), M['Bench printer A']);
  const G = act('asha', work.program_add, {
    name: 'Open Build Mentorship',
    kind: 'mentorship',
    owner_id: users.kabir.id,
    start: day(-60),
    end: day(45),
    seats: 20,
    budget: 60000,
    description: 'Engineering and school students, working professionals and early founders build IoT, robotics and software projects with a mentor.',
    success: 'Twelve people finish a working prototype, and half come back to mentor someone else.',
  }).id;
  const S = act('asha', work.program_add, { name: 'School Maker Days', kind: 'stem', owner_id: users.meera.id, start: day(-90), end: day(60), seats: 60, budget: 90000, description: 'Hands-on electronics and robotics for Grades 5 to 8, run with two partner schools in Mumbai.', success: 'Every child builds one thing that works and takes it home.' }).id;
  const owl = act('meera', stock.kit_add, {
    name: 'Glow owl',
    audience: 'Grade 5',
    serves: 1,
    description: 'Felt owl with a light-up eye.',
    lines: [
      { item_id: I['Felt sheet'], qty: 1 },
      { item_id: I['Red LED 5mm'], qty: 2 },
      { item_id: I['Coin cell CR2032'], qty: 1 },
    ],
  }).id;
  act('meera', stock.kit_add, {
    name: 'Obstacle robot',
    audience: 'Grade 8',
    serves: 3,
    lines: [
      { item_id: I['Arduino Uno'], qty: 1, reusable: 1 },
      { item_id: I['Motor driver L298N'], qty: 1, reusable: 1 },
      { item_id: I['BO motor 100 RPM'], qty: 2, reusable: 1 },
      { item_id: I['Ultrasonic sensor HC-SR04'], qty: 1, reusable: 1 },
      { item_id: I['Jumper wires M-M'], qty: 20 },
    ],
  });
  const P = {};
  for (const [key, n, own, start, due, desc, prog] of [
    ['line', 'ESP32 robotic arm', 'meera', -20, 6, 'A five-joint arm driven from any phone browser. We use it to teach how an IoT project fits together.', G],
    ['bin', 'Smart dustbin', 'rohan', -34, 12, 'Opens when a hand comes close and reports when it is full.', G],
    ['weather', 'Campus weather station', 'kabir', -48, 25, 'Logs temperature, humidity and rain, and shows them on a screen in the lobby.', null],
  ]) {
    P[key] = act('asha', work.project_add, {
      name: n,
      owner_id: users[own].id,
      start: day(start),
      due: day(due),
      description: desc,
      program_id: prog,
      tags: key === 'line' ? 'robot esp32 iot servo' : '',
    }).id;
  }
  act('asha', work.project_edit, { members: [users.meera.id, users.dev.id] }, { id: P.line });
  for (const [p, parts] of Object.entries({
    line: [
      ['ESP32 dev board', 1],
      ['Servo motor MG995', 3],
      ['Servo motor SG90', 2],
      ['PLA filament black', 1],
      ['Jumper wires M-M', 20],
    ],
    bin: [
      ['ESP32 dev board', 1],
      ['Servo motor MG995', 1],
      ['Ultrasonic sensor HC-SR04', 2],
      ['3 mm plywood sheet', 4],
      ['Castor wheel', 4],
    ],
    weather: [
      ['ESP32 dev board', 2],
      ['Li-ion cell 18650', 2],
      ['PLA filament white', 1],
    ],
  })) {
    for (const [n, q] of list(parts)) {
      act('asha', work.bom_add, { item_id: I[n], qty: q }, { id: P[p] });
    }
  }
  act('asha', work.bom_add, { label: 'Rain gauge sensor', qty: 1 }, { id: P.weather });
  for (const [p, t, who, due, st, why] of [
    ['line', 'Print the arm links', 'dev', -2, 'done', ''],
    ['line', 'Wire the servo power board', 'dev', 1, 'doing', ''],
    ['line', 'Calibrate the home position', 'meera', 4, 'todo', ''],
    ['bin', 'Cut the plywood body', 'rohan', -3, 'todo', ''],
    ['bin', 'Mount the lid servo', 'dev', 2, 'blocked', 'Waiting for castor wheels'],
    ['bin', 'Write the fill-level alert', 'meera', 6, 'todo', ''],
    ['weather', 'Design the rain cover', 'kabir', 9, 'doing', ''],
    ['weather', 'Calibrate the humidity sensor', 'kabir', 14, 'todo', ''],
    [null, 'Label the new drawers', 'dev', 0, 'todo', ''],
    [null, 'Plan next month’s workshops', 'asha', 3, 'todo', ''],
  ]) {
    t_ = act('asha', work.task_add, { title: t, project_id: yes(p) ? P[p] : null, assignee_id: users[who].id, due: day(due) });
    if (st !== 'todo') {
      act('asha', work.task_edit, { status: st, blocked: why }, { id: t_.id });
    }
  }
  for (const [p, t, due, done] of [
    ['line', 'Picks and places a cube', 3, 0],
    ['line', 'Demo day', 6, 0],
    ['bin', 'Lid opens every time', -4, 0],
    ['weather', 'One week of clean data', 20, 0],
    ['weather', 'Enclosure fitted', -10, 1],
  ]) {
    m = act('asha', work.milestone_add, { title: t, due: day(due) }, { id: P[p] });
    if (yes(done)) {
      act('asha', work.milestone_edit, { done: 1 }, { id: m.id });
    }
  }
  for (const [n, step] of [
    ['Red LED 5mm', [15, 40]],
    ['Jumper wires M-M', [10, 35]],
    ['3 mm plywood sheet', [1, 4]],
    ['Coin cell CR2032', [4, 9]],
    ['PLA filament white', [1, 1]],
  ]) {
    for (const k of range(9, 0, -1)) {
      [q, ts] = [rnd.randint(...list(step)), now.plus(-span.days(k * 5 - rnd.randint(1, 4)))];
      c.insert('moves', {
        ts: ts.iso(),
        user_id: users[rnd.choice(['meera', 'rohan', 'dev'])].id,
        item_id: I[n],
        location_id: 1,
        delta: -q,
        balance: null,
        reason: 'use',
        project_id: rnd.choice([null, ...Object.values(P)]),
      });
    }
  }
  c.run("UPDATE moves SET ts=? WHERE reason='opening'", now.plus(-span.days(70)).iso());
  for (const [u, n, q, due, p] of [
    ['dev', 'Digital multimeter', 1, -2, null],
    ['rohan', 'Digital caliper', 1, 4, 'bin'],
    ['meera', 'Soldering iron', 2, 2, 'line'],
    ['dev', 'ESP32 dev board', 1, 5, 'line'],
  ]) {
    ln = act(u, stock.take, { item_id: I[n], qty: q, borrow: 1, project_id: yes(p) ? P[p] : null, due: day(Math.max(due, 0)) });
    if (due < 0) {
      c.run('UPDATE loans SET due=?, out_at=? WHERE id=(SELECT MAX(id) FROM loans)', day(due), now.plus(-span.days(9)).iso());
    }
  }
  const slot = (d, h, m = 0) => now.plus(span.days(d)).with({ hour: h, minute: m }).iso('minutes');
  for (const [u, m, d, a, b, p] of [
    ['rohan', 'Laser cutter 60W', 1, 10, 12, 'bin'],
    ['dev', 'Bench printer A', 1, 14, 17, 'line'],
    ['kabir', 'Bench printer B', 2, 11, 15, 'weather'],
    ['dev', 'Drill press', 3, 15, 16, 'line'],
    ['kabir', 'Laser cutter 60W', 4, 13, 14, null],
  ]) {
    act(u, machines.booking_add, { machine_id: M[m], start: slot(d, a), end: slot(d, b), project_id: yes(p) ? P[p] : null });
  }
  for (const [d, m, h, p] of [
    [-3, 'Laser cutter 60W', 1.5, 'bin'],
    [-5, 'Bench printer A', 6, 'line'],
    [-2, 'Bench printer A', 4.5, 'weather'],
    [-4, 'Desktop CNC', 2, 'bin'],
    [-1, 'Drill press', 0.5, 'line'],
  ]) {
    c.insert('bookings', {
      machine_id: M[m],
      user_id: users.rohan.id,
      project_id: P[p],
      start: slot(d, 11),
      end: slot(d, 13),
      status: 'done',
      used_hours: h,
    });
  }
  act('dev', machines.ticket_add, {
    machine_id: M['Bench printer B'],
    title: 'Nozzle clogs after ten minutes',
    detail: 'Black PLA, 200 degrees. Cleaned once already.',
    severity: 'stops-work',
  });
  act('rohan', machines.ticket_add, { machine_id: M['Desktop CNC'], title: 'Vacuum hose is loose', severity: 'minor' });
  const people = [];
  for (const [n, g, st, mentor, goal, j] of [
    ['Ishaan P.', 'Grade 9', 'active', 'meera', 'robotics and arduino', -50],
    ['Tara M.', 'Engineering student', 'active', 'rohan', 'cad and laser cut enclosures', -45],
    ['Zoya K.', 'Grade 11', 'active', 'meera', 'iot sensors', -40],
    ['Neel S.', 'Grade 10', 'enrolled', 'kabir', '3d printing', -30],
    ['Anvi R.', 'Engineering student', 'enquiry', null, 'electronics', -4],
    ['Farhan A.', 'Grade 12', 'completed', 'kabir', 'home automation', -58],
  ]) {
    people.push(
      act(
        'kabir',
        work.person_add,
        { name: n, grp: g, status: st, mentor_id: yes(mentor) ? users[mentor].id : null, goal, project_id: n.startsWith('Ishaan') ? P.line : null },
        { id: G },
      ).id,
    );
    c.run('UPDATE people SET joined=? WHERE id=?', day(j), people.at(-1));
  }
  for (const w of range(5, 0, -1)) {
    m = act(
      'kabir',
      work.meet_add,
      { title: 'Open bench evening', start: slot(-7 * w + 1, 17), minutes: 120, trainer_id: users.meera.id, place: 'Main lab' },
      { id: G },
    ).id;
    act(
      'kabir',
      work.attendance,
      { marks: Object.fromEntries(list(people.slice(0, 4)).map(p => [str(p), !(p === people[3] || rnd.random() < 0.22)])) },
      { id: m },
    );
  }
  act(
    'kabir',
    work.meet_add,
    { title: 'Open bench evening', start: slot(0, 17), minutes: 120, trainer_id: users.meera.id, place: 'Main lab', repeat: 6 },
    { id: G },
  );
  act(
    'meera',
    work.meet_add,
    { title: 'Glow owls, Class 5B', start: slot(2, 11), minutes: 90, trainer_id: users.meera.id, kit_id: owl, kit_times: 40, place: 'Main lab' },
    { id: S },
  );
  for (const [n, who, prob, sol, own, st, rs, ago] of [
    [
      'Low-cost braille labels',
      "Zoya's team",
      'Pharmacies near the lab hand out medicine without labels that blind customers can read by touch.',
      'A press-on label printed on any FDM printer.',
      'meera',
      'prototype',
      [
        [4, 'Spoke with 7 users'],
        [4, 'Two students, 6 h a week'],
        [4, 'Test print readable'],
        [5, 'PLA and one printer'],
        [4, 'Local pharmacy interested'],
      ],
      21,
    ],
    [
      'Water tank alert for housing societies',
      'Tara M.',
      'Residents find out the overhead tank is empty only when the taps run dry.',
      'A battery-powered level sensor that messages the watchman.',
      'rohan',
      'explore',
      [
        [4, 'Spoke with 12 residents'],
        [3, 'One person so far'],
        [4, 'Breadboard version works'],
        [3, ''],
      ],
      33,
    ],
    ['Fall alert for elders living alone', 'Walk-in', '', '', null, 'prospect', [], 6],
  ]) {
    v = act('asha', work.venture_add, {
      name: n,
      contact: who,
      problem: prob,
      solution: sol,
      owner_id: yes(own) ? users[own].id : null,
      source: 'Open Build Mentorship',
    }).id;
    for (const [k, [r, e]] of zip(list(work.CRITERIA), list(rs))) {
      act('meera', work.venture_rate, { criterion: k.key, rating: r, evidence: e }, { id: v });
    }
    for (const s of list(work.ORDER.slice(1, work.ORDER.indexOf(st) + 1))) {
      act('asha', work.venture_stage, { to: s, reason: 'Gate review with the team' }, { id: v });
    }
    c.run('UPDATE ventures SET entered=? WHERE id=?', now.plus(-span.days(ago)).iso(), v);
  }
  programs(c, { act, users, day, slot, rnd, G, S, P });
  r = act('kabir', stock.req_add, {
    title: 'Robotics restock',
    project_id: P.bin,
    needed: day(7),
    lines: [
      { item_id: I['Castor wheel'], qty: 30, cost: 25, vendor: 'Robo Mart' },
      { item_id: I['IR sensor module'], qty: 20, cost: 35, vendor: 'Robo Mart' },
    ],
  });
  act('kabir', stock.req_status, { to: 'submitted' }, { id: r.id });
  act('meera', library.article_add, {
    title: 'Soldering basics',
    kind: 'sop',
    tags: 'solder iron joint',
    body: `## Steps
1. Extraction on, glasses on
2. Heat the pad and the leg together for two seconds
3. Feed solder into the joint, not the iron
4. Remove solder, then the iron

## A good joint
Shiny, cone shaped, no gaps.

## Stop if
- The tip is black: clean and tin it
- The pad lifts: too hot or too long`,
  });
  act('rohan', library.article_add, {
    title: 'Robotic arm: give the servos their own power',
    kind: 'lesson',
    project_id: P.line,
    tags: 'robot servo esp32 power',
    body: `We lost two days to random resets. The servos were drawing power through the ESP32 board, and every big move browned it out. With a **separate 5 V supply** and a **shared ground**, the resets stopped.

Next time: wire the power before writing any code.`,
  });
  act(
    'rohan',
    library.note_add,
    { body: "Laser lens cleaned. Two offcuts left on the bench for tomorrow's class.", kind: 'handover' },
    { entity: 'lab', id: 0 },
  );
  act(
    'meera',
    library.note_add,
    { body: 'Servo board is wired for three joints. @dev please finish the other two before Thursday.' },
    { entity: 'project', id: P.line },
  );
  for (const k of [0, 1, 2]) {
    act('dev', library.checklist_tick, { step: k }, { id: 1 });
  }
}

/** The rest of the portfolio, all made up: a program at risk, one on track, one being planned, one finished. */
function programs(c, { act, users, day, slot, rnd, G, S }) {
  const add = (who, body) => act(who, work.program_add, body).id;
  const R = add('asha', { name: 'First Build Pilot', kind: 'stem', owner_id: users.rohan.id, start: day(-40), end: day(16), seats: 30, budget: 70000, description: 'Started online, now moving into a partner school. Students learn a skill first, then build an answer to a problem they picked.', success: 'Every student leaves with something they built, and the school runs two activities on its own.' });
  const F = add('asha', { name: 'Edge AI Evenings', kind: 'workshop', owner_id: users.rohan.id, start: day(-30), end: day(54), seats: 25, budget: 18000, description: 'Engineering students and working professionals put small AI models on boards they can hold.', success: 'Fifteen people run their own model on a device, without the cloud.' });
  const N = add('asha', { name: 'Student Mentor Internship', template: 'internship', owner_id: users.kabir.id, start: day(18), seats: 6, status: 'planned', budget: 40000, description: 'Six student mentors, each with a supervisor, a project and learners to support.', success: 'Five interns finish a project and run a session on their own.' });
  const D = add('asha', { name: 'Campus IoT Sprint', kind: 'workshop', owner_id: users.meera.id, start: day(-150), end: day(-108), seats: 16, budget: 25000, status: 'closed', description: 'Six Saturdays to build things the campus can use.', success: 'Ten installations working on campus by the last day.' });
  c.run('UPDATE programs SET created=? WHERE id<>?', day(-70) + 'T10:00:00', N);
  const each = (id, fn, rows, keys) => { for (const r of rows) act('asha', fn, Object.fromEntries(keys.map((k, i) => [k, r[i]])), { id }); };
  const plan = (id, rows) => { for (const [title, a, z, done] of rows) { const p = act('asha', pgm.phase_add, { title, start: day(a), due: day(z) }, { id }).id; if (done) c.run('UPDATE phases SET done_at=? WHERE id=?', day(Math.min(z, -1)) + 'T17:00:00', p); } };
  plan(G, [['Reach out and enrol', -60, -46, 1], ['Learn the basics', -45, -20, 1], ['Build with a mentor', -19, 28, 0], ['Showcase and close', 29, 45, 0]]);
  plan(S, [['Agree dates with schools', -90, -70, 1], ['Pilot class', -69, -60, 1], ['Run the sessions', -59, 40, 0], ['Student show', 41, 60, 0]]);
  plan(R, [['Run the online pilot', -40, -28, 1], ['Set up at the school', -27, -9, 0], ['Build in person', -8, 9, 0], ['Decide what next', 10, 16, 0]]);
  plan(F, [['Plan the boards and data', -30, -17, 1], ['Weekly evenings', -16, 47, 0], ['Demo night', 48, 54, 0]]);
  plan(D, [['Pick campus problems', -150, -143, 1], ['Build', -142, -115, 1], ['Install and show', -114, -108, 1]]);
  const goals = (id, rows) => each(id, pgm.goal_add, rows, ['title', 'source', 'target', 'actual', 'unit']);
  goals(G, [['Learners enrolled', 'joined', 18], ['Average attendance', 'attendance', 75], ['Learners who finish', 'completed', 12], ['Projects finished', 'projects', 6]]);
  goals(S, [['Children taking part', 'joined', 28], ['Sessions held', 'sessions', 8], ['Learner hours', 'hours', 240]]);
  goals(R, [['Students taking part', 'joined', 30], ['Activities the teachers can run alone', 'manual', 2, 0, 'activities']]);
  goals(F, [['Models running on a board', 'manual', 15, 7, 'models'], ['Evenings held', 'sessions', 6]]);
  goals(D, [['People enrolled', 'joined', 9], ['Installations on campus', 'manual', 10, 11, 'installations']]);
  const people = (id, names, grp, kids) => names.map(([n, st, mentor], i) => { const pid = act('asha', work.person_add, { name: n, grp: Array.isArray(grp) ? grp[i % grp.length] : grp, status: st || 'active', mentor_id: mentor ? users[mentor].id : null, goal: kids || '' }, { id }).id; c.run('UPDATE people SET joined=? WHERE id=?', day({ [G]: -48, [S]: -62, [R]: -12, [F]: -16, [D]: -148 }[id] + (i % 5)), pid); return pid; });
  const more = people(G, [['Kiran B.', 'active', 'rohan'], ['Maya T.', 'active', 'meera'], ['Aarav L.', 'active', 'kabir'], ['Diya N.', 'active', 'rohan'], ['Sana W.', 'completed', 'meera'], ['Om V.', 'enrolled'], ['Leela C.', 'enquiry']], ['Engineering student', 'Working professional', 'Grade 11', 'Engineering student', 'Founder', 'Grade 10', 'Working professional'], 'Build a first IoT prototype');
  const kids = people(S, 'Aditi,Bilal,Chitra,Danish,Esha,Faiz,Gauri,Hari,Isha,Jatin,Kavya,Lokesh,Mira,Nakul,Ojas,Pari,Reva,Sahil,Tanvi,Uday,Vani,Yash,Zara,Arjun'.split(',').map(n => [n + ' (5B)']), 'Grade 5');
  const vill = people(R, ['Bhavna', 'Chandu', 'Geeta', 'Kishor', 'Lata', 'Mohan', 'Rekha', 'Suraj', 'Usha'].map(n => [n + ' (Std 7)', 'enrolled']), 'Grade 7');
  const fix = people(F, [['Joel F.'], ['Pooja H.'], ['Irfan Q.'], ['Sneha J.'], ['Rhea D.'], ['Tushar G.'], ['Alok M.'], ['Nisha P.']], ['Engineering student', 'Working professional', 'Founder', 'Engineering student'], 'Run a small model on an ESP32');
  const done = people(D, ['Akash', 'Bina', 'Chirag', 'Devika', 'Ekta', 'Firoz', 'Gita', 'Hemant', 'Indu', 'Jai'].map((n, i) => [n, i === 9 ? 'dropped' : 'completed', i % 2 ? 'meera' : 'rohan']), ['Engineering student', 'Working professional', 'Grade 12']);
  const held = (id, title, who, days, list, miss, mins, notes = '') => { for (const d of days) { const m = act('asha', work.meet_add, { title, start: slot(d, id === F || id === G ? 18 : 11), minutes: mins, trainer_id: users[who].id, place: 'Main lab' }, { id }).id; act('asha', work.attendance, { marks: Object.fromEntries(list.map(p => [String(p), rnd.random() >= miss])), notes }, { id: m }); } };
  held(S, 'Circuit basics', 'meera', [-54, -47, -33, -19, -5], kids, 0.1, 90, 'Every table got a light working. Two needed help with polarity.');
  held(R, 'First Build in person', 'rohan', [-7], vill, 0.5, 120, 'No printer yet, so half the class watched instead of building.');
  held(F, 'Edge AI evening', 'rohan', [-16, -9, -2], fix, 0.15, 180, 'Everyone trained a small sound classifier and tried it on a board.');
  held(D, 'Sprint Saturday', 'meera', [-144, -137, -130, -123, -116, -109], done, 0.12, 180);
  held(G, 'Mentor check-in', 'kabir', [-12, -4], more.slice(0, 4), 0.1, 60);
  for (const [id, title, who, d, h, mins, place] of [[F, 'Edge AI evening', 'rohan', 5, 18, 180, 'Main lab'], [S, 'Circuit basics, second school', 'meera', 6, 11, 90, 'Main lab'], [R, 'First Build in person', 'rohan', 4, 10, 120, 'Seaview School'], [G, 'Mentor meet-up', 'kabir', 3, 16, 45, 'Online']]) act('asha', work.meet_add, { title, start: slot(d, h), minutes: mins, trainer_id: users[who].id, place }, { id });
  c.run("UPDATE people SET last_touch=? WHERE status IN('enrolled','active') AND id<>(SELECT id FROM people WHERE name='Om V.')", day(-3) + 'T12:00:00');
  each(G, pgm.risk_add, [['risk', 'Two mentors have semester exams next month', 'medium', users.kabir.id, day(9), 'Ask past learners to cover four evenings.'], ['decision', 'Run a second evening each week?', 'medium', users.asha.id, day(4), 'Seven people are waiting. It needs one more trainer.']], ['kind', 'title', 'level', 'owner_id', 'due', 'detail']);
  each(S, pgm.risk_add, [['risk', 'Exams clash with the last three sessions', 'medium', users.meera.id, day(12), 'The school shares its calendar next week.']], ['kind', 'title', 'level', 'owner_id', 'due', 'detail']);
  each(R, pgm.risk_add, [['issue', 'Shared 3D printer hasn’t arrived', 'high', users.rohan.id, day(-1), 'The supplier moved delivery twice. Students can’t make what they design.'], ['decision', 'Extend the pilot by three weeks?', 'high', users.asha.id, day(-2), 'Extending costs about 14,000 more. Not extending means only two in-person sessions.'], ['risk', 'The school’s contact teacher is on leave', 'medium', users.rohan.id, day(6), '']], ['kind', 'title', 'level', 'owner_id', 'due', 'detail']);
  each(G, pgm.partner_add, [['Harbour Engineering College', 'college', 'active', 'Sends learners and lends a seminar room', 'Student office']], ['name', 'kind', 'status', 'gives', 'contact']);
  each(S, pgm.partner_add, [['Creekside School', 'school', 'active', 'Two Grade 5 classes and a teacher on hand', 'Science coordinator'], ['Hillview School', 'school', 'agreed', 'One Grade 6 class from next month', 'Principal’s office'], ['Lantern Trust', 'funder', 'active', 'Pays for kits', 'Program officer']], ['name', 'kind', 'status', 'gives', 'contact']);
  each(R, pgm.partner_add, [['Seaview School', 'school', 'active', 'A classroom, and one teacher', 'Head teacher'], ['Banyan Learning Collective', 'ngo', 'active', 'Ran the online pilot with us', 'Program coordinator']], ['name', 'kind', 'status', 'gives', 'contact']);
  each(F, pgm.partner_add, [['Tidewater Electronics', 'company', 'active', 'Boards at cost, and one guest engineer', 'Community lead']], ['name', 'kind', 'status', 'gives', 'contact']);
  for (const [id, rows] of [[G, [['Refreshments for eight evenings', 6400, -8], ['Mentor travel', 9800, -15], ['Safety glasses', 3200, -40]]], [S, [['Felt, LEDs and cells for 90 kits', 31500, -58], ['Printing', 2600, -30]]], [R, [['3D printer, paid in advance', 38000, -20], ['Boards and sensors for 30 students', 21500, -22], ['Travel to the school', 5200, -7]]], [F, [['Microphone and motion sensors', 6900, -20]]], [D, [['Boards, sensors and enclosures', 17400, -140], ['Show day', 5200, -108]]]]) each(id, pgm.spend_add, rows.map(([t, a, d]) => [t, a, day(d)]), ['title', 'amount', 'day']);
  for (const [who, id, call, what, next, win, ago] of [
    ['kabir', G, 'good', 'Six learners moved from basics to their own builds.', 'Match the last learner with a mentor.', 'A founder in the group showed her first working prototype to a customer.', 5],
    ['meera', S, 'good', 'Fifth class done. Kits ready for the next school.', 'Pilot the Grade 6 version.', 'A teacher at Creekside ran an activity on her own.', 4],
    ['rohan', R, 'risk', 'First in-person session done, but without the printer.', 'Queue prints on the lab’s printer and carry them over, or move the next session.', '', 6],
    ['rohan', F, 'good', 'Third evening: seven people have a model running on a board.', 'Move from sound to motion data.', 'A nurse built a prototype that hears a call bell in a noisy ward.', 2],
    ['meera', D, 'good', 'Closed. Eleven installations working on campus.', '', 'The RFID attendance reader is now used at the lab door.', 107]]) { act(who, pgm.update_add, { call, done: what, next, win }, { id }); c.run('UPDATE updates SET ts=? WHERE id=(SELECT MAX(id) FROM updates)', day(-ago) + 'T18:00:00'); }
  for (const [id, title, who, due, st] of [[G, 'Find one more mentor for electronics', 'kabir', 5, 'todo'], [G, 'Book the showcase hall', 'asha', 8, 'doing'], [S, 'Collect consent forms from Hillview School', 'meera', 3, 'doing'], [S, 'Check stock for 40 owl kits', 'dev', 1, 'todo'], [R, 'Print the first set of parts at the lab', 'dev', -1, 'todo'], [R, 'Call the supplier again', 'rohan', -4, 'todo'], [F, 'Collect motion data for the next evening', 'rohan', 10, 'todo']]) { const t = act('asha', work.task_add, { title, program_id: id, assignee_id: users[who].id, due: day(due) }); if (st !== 'todo') c.run('UPDATE tasks SET status=? WHERE id=?', st, t.id); }
  for (const [name, out, who] of [['RFID attendance reader', 'Installed at the lab door. Logs every entry to a sheet.', 'meera'], ['Automatic plant watering', 'Waters the front garden when the soil is dry.', 'rohan'], ['Rain sensor for open windows', 'Warns the library before the books get wet.', 'meera']]) c.run("UPDATE projects SET status='done', outcome=? WHERE id=?", out, act('asha', work.project_add, { name, owner_id: users[who].id, start: day(-142), due: day(-108), program_id: D }).id);
  const pen = act('asha', work.project_add, { name: 'Pen plotter from an old 3D printer', owner_id: users.kabir.id, start: day(-10), due: day(30), program_id: G, description: 'A retired printer gets a pen holder and new firmware settings.' }).id;
  for (const [title, who, due] of [['Design the pen holder', 'dev', 6], ['Plot a first test drawing', 'kabir', 18]]) act('asha', work.task_add, { title, project_id: pen, assignee_id: users[who].id, due: day(due) });
  c.run('DELETE FROM notices');
  c.user = users.asha;
}
