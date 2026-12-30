CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  role TEXT NOT NULL CHECK(role IN('lead','admin','trainer','intern')),
  pw TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  skills TEXT NOT NULL DEFAULT '', color INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL);
CREATE TABLE sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  surface TEXT NOT NULL, ua TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL, seen REAL NOT NULL, expires REAL NOT NULL);
CREATE TABLE throttle(key TEXT PRIMARY KEY, fails INTEGER NOT NULL, until REAL NOT NULL);
CREATE TABLE idem(key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, body TEXT NOT NULL, ts REAL NOT NULL);
CREATE TABLE audit(
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, user_id INTEGER, who TEXT NOT NULL, action TEXT NOT NULL,
  entity TEXT NOT NULL, entity_id INTEGER, summary TEXT NOT NULL, ip TEXT NOT NULL DEFAULT '',
  prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX audit_entity ON audit(entity, entity_id);

CREATE TABLE locations(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, zone TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE items(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN('component','consumable','tool','kitpart')),
  category TEXT NOT NULL DEFAULT 'General', unit TEXT NOT NULL DEFAULT 'pcs',
  returnable INTEGER NOT NULL DEFAULT 0, min_qty REAL NOT NULL DEFAULT 0 CHECK(min_qty>=0),
  cost REAL, vendor TEXT NOT NULL DEFAULT '', aliases TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', hazard TEXT NOT NULL DEFAULT '', flag TEXT NOT NULL DEFAULT '',
  ordered REAL, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','retired')), created TEXT NOT NULL);
CREATE INDEX items_name ON items(name);
-- qty NULL means "we know it is there, nobody has counted it"
CREATE TABLE stock(
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES locations(id), bin TEXT NOT NULL DEFAULT '',
  qty REAL CHECK(qty IS NULL OR qty>=0), counted_at TEXT, UNIQUE(item_id, location_id, bin));
CREATE TABLE loans(
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL CHECK(qty>0),
  returned REAL NOT NULL DEFAULT 0, lost REAL NOT NULL DEFAULT 0,
  location_id INTEGER NOT NULL REFERENCES locations(id), bin TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL REFERENCES users(id), person TEXT NOT NULL DEFAULT '',
  project_id INTEGER REFERENCES projects(id), kit_run_id INTEGER, out_at TEXT NOT NULL, due TEXT,
  closed_at TEXT, note TEXT NOT NULL DEFAULT '');
CREATE INDEX loans_open ON loans(closed_at, item_id);
CREATE TABLE moves(
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, user_id INTEGER REFERENCES users(id), item_id INTEGER NOT NULL REFERENCES items(id),
  location_id INTEGER REFERENCES locations(id), bin TEXT NOT NULL DEFAULT '', delta REAL NOT NULL, balance REAL,
  reason TEXT NOT NULL, project_id INTEGER REFERENCES projects(id), loan_id INTEGER, person TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', undone INTEGER NOT NULL DEFAULT 0, batch TEXT NOT NULL DEFAULT '');
CREATE INDEX moves_item ON moves(item_id, ts);
CREATE INDEX moves_ts ON moves(ts);

CREATE TABLE kits(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, audience TEXT NOT NULL DEFAULT '',
  serves INTEGER NOT NULL DEFAULT 1, description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE kit_lines(
  id INTEGER PRIMARY KEY, kit_id INTEGER NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id), label TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, reusable INTEGER NOT NULL DEFAULT 0);
CREATE TABLE kit_runs(
  id INTEGER PRIMARY KEY, kit_id INTEGER NOT NULL REFERENCES kits(id), times INTEGER NOT NULL, ts TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id), note TEXT NOT NULL DEFAULT '');

CREATE TABLE stocktakes(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, location_id INTEGER REFERENCES locations(id), status TEXT NOT NULL DEFAULT 'open'
  CHECK(status IN('open','applied','cancelled')), created_by INTEGER REFERENCES users(id), created TEXT NOT NULL, closed TEXT);
CREATE TABLE counts(
  id INTEGER PRIMARY KEY, stocktake_id INTEGER NOT NULL REFERENCES stocktakes(id) ON DELETE CASCADE,
  stock_id INTEGER NOT NULL REFERENCES stock(id) ON DELETE CASCADE, expected REAL, counted REAL,
  user_id INTEGER REFERENCES users(id), ts TEXT, UNIQUE(stocktake_id, stock_id));

CREATE TABLE machines(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '', serial TEXT NOT NULL DEFAULT '', location_id INTEGER REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'ok' CHECK(status IN('ok','limited','down','retired')),
  bookable INTEGER NOT NULL DEFAULT 1, induction INTEGER NOT NULL DEFAULT 0, hours REAL NOT NULL DEFAULT 0,
  safety TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', aliases TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE plans(
  id INTEGER PRIMARY KEY, machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE, title TEXT NOT NULL,
  every_days INTEGER, every_hours REAL, last_done TEXT, last_hours REAL NOT NULL DEFAULT 0,
  steps TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE services(
  id INTEGER PRIMARY KEY, machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE, plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  ts TEXT NOT NULL, user_id INTEGER REFERENCES users(id), kind TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', cost REAL, hours REAL);
CREATE TABLE tickets(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, machine_id INTEGER REFERENCES machines(id), item_id INTEGER REFERENCES items(id),
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', severity TEXT NOT NULL DEFAULT 'normal'
  CHECK(severity IN('minor','normal','stops-work','safety')), status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','fixing','closed')),
  by_id INTEGER REFERENCES users(id), assignee_id INTEGER REFERENCES users(id), created TEXT NOT NULL, closed TEXT, fix TEXT NOT NULL DEFAULT '');
CREATE TABLE inductions(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE, by_id INTEGER REFERENCES users(id),
  ts TEXT NOT NULL, expires TEXT, UNIQUE(user_id, machine_id));
CREATE TABLE bookings(
  id INTEGER PRIMARY KEY, machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id), project_id INTEGER REFERENCES projects(id), start TEXT NOT NULL, "end" TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'booked' CHECK(status IN('booked','done','cancelled')), used_hours REAL,
  CHECK("end">start));
CREATE INDEX bookings_time ON bookings(machine_id, start);

CREATE TABLE programs(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'mentorship',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('planned','active','paused','closed')), owner_id INTEGER REFERENCES users(id),
  start TEXT, "end" TEXT, seats INTEGER, description TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE people(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, name TEXT NOT NULL,
  grp TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'enquiry'
  CHECK(status IN('enquiry','enrolled','active','completed','dropped')), mentor_id INTEGER REFERENCES users(id),
  project_id INTEGER REFERENCES projects(id), goal TEXT NOT NULL DEFAULT '', joined TEXT NOT NULL, last_touch TEXT);
CREATE TABLE meets(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, title TEXT NOT NULL,
  start TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 60, trainer_id INTEGER REFERENCES users(id), place TEXT NOT NULL DEFAULT '',
  kit_id INTEGER REFERENCES kits(id), kit_times INTEGER NOT NULL DEFAULT 1, plan TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN('planned','done','cancelled')));
CREATE TABLE attendance(
  meet_id INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  present INTEGER NOT NULL, PRIMARY KEY(meet_id, person_id));

CREATE TABLE projects(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('idea','active','hold','done','archived')),
  owner_id INTEGER REFERENCES users(id), program_id INTEGER REFERENCES programs(id), venture_id INTEGER REFERENCES ventures(id),
  start TEXT, due TEXT, description TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE members(project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY(project_id,user_id));
CREATE TABLE milestones(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, due TEXT, done_at TEXT);
CREATE TABLE tasks(
  id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  assignee_id INTEGER REFERENCES users(id), due TEXT, priority INTEGER NOT NULL DEFAULT 2 CHECK(priority IN(1,2,3)),
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN('todo','doing','blocked','done')), blocked TEXT NOT NULL DEFAULT '',
  by_id INTEGER REFERENCES users(id), created TEXT NOT NULL, done_at TEXT);
CREATE INDEX tasks_who ON tasks(assignee_id, status);
CREATE TABLE bom(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, item_id INTEGER REFERENCES items(id),
  label TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>0), reserved REAL NOT NULL DEFAULT 0, issued REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');
CREATE TABLE reqs(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft'
  CHECK(status IN('draft','submitted','approved','ordered','received','rejected')), by_id INTEGER REFERENCES users(id),
  decided_by INTEGER REFERENCES users(id), project_id INTEGER REFERENCES projects(id), needed TEXT, note TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE req_lines(
  id INTEGER PRIMARY KEY, req_id INTEGER NOT NULL REFERENCES reqs(id) ON DELETE CASCADE, item_id INTEGER REFERENCES items(id),
  label TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>0), cost REAL, vendor TEXT NOT NULL DEFAULT '', received REAL NOT NULL DEFAULT 0);

CREATE TABLE ventures(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', problem TEXT NOT NULL DEFAULT '',
  solution TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'prospect' CHECK(stage IN('prospect','explore','prototype','ready','parked')),
  owner_id INTEGER REFERENCES users(id), program_id INTEGER REFERENCES programs(id), hold TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
  entered TEXT NOT NULL, revisit TEXT, created TEXT NOT NULL);
CREATE TABLE ratings(
  venture_id INTEGER NOT NULL REFERENCES ventures(id) ON DELETE CASCADE, criterion TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  evidence TEXT NOT NULL DEFAULT '', user_id INTEGER REFERENCES users(id), ts TEXT NOT NULL, PRIMARY KEY(venture_id, criterion));
CREATE TABLE stage_log(
  id INTEGER PRIMARY KEY, venture_id INTEGER NOT NULL REFERENCES ventures(id) ON DELETE CASCADE, ts TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id), from_stage TEXT NOT NULL, to_stage TEXT NOT NULL, score REAL, reason TEXT NOT NULL DEFAULT '');

CREATE TABLE articles(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('sop','safety','guide','lesson')), body TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '', machine_id INTEGER REFERENCES machines(id), project_id INTEGER REFERENCES projects(id),
  must_read INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, author_id INTEGER REFERENCES users(id), created TEXT NOT NULL, updated TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE reads(article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, ts TEXT NOT NULL, PRIMARY KEY(article_id, user_id));
CREATE TABLE checklists(id INTEGER PRIMARY KEY, title TEXT NOT NULL, cadence TEXT NOT NULL DEFAULT 'daily' CHECK(cadence IN('daily','weekly','as-needed')),
  steps TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE checks(id INTEGER PRIMARY KEY, checklist_id INTEGER NOT NULL REFERENCES checklists(id) ON DELETE CASCADE, day TEXT NOT NULL,
  ticks TEXT NOT NULL DEFAULT '{}', done_at TEXT, user_id INTEGER REFERENCES users(id), UNIQUE(checklist_id, day));

CREATE TABLE notes(
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'note', user_id INTEGER REFERENCES users(id),
  ts TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX notes_entity ON notes(entity, entity_id);
CREATE TABLE files(
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  path TEXT NOT NULL, user_id INTEGER REFERENCES users(id), ts TEXT NOT NULL);
CREATE INDEX files_entity ON files(entity, entity_id);
CREATE TABLE notices(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ts TEXT NOT NULL, text TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '', read INTEGER NOT NULL DEFAULT 0);
-- file contents, in pieces small enough for one row each
CREATE TABLE blobs(key TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(key, n)) WITHOUT ROWID;
CREATE TABLE backups(name TEXT PRIMARY KEY, ts TEXT NOT NULL, size INTEGER NOT NULL) WITHOUT ROWID;

-- the free plan counts every row read, so look-ups by these columns must not scan
CREATE INDEX loans_item ON loans(item_id, closed_at);
CREATE INDEX bom_item ON bom(item_id);
CREATE INDEX bom_project ON bom(project_id);
CREATE INDEX moves_project ON moves(project_id);
CREATE INDEX moves_batch ON moves(batch) WHERE batch<>'';
CREATE INDEX stock_place ON stock(location_id);
CREATE INDEX kit_lines_kit ON kit_lines(kit_id);
CREATE INDEX kit_lines_item ON kit_lines(item_id);
CREATE INDEX counts_take ON counts(stocktake_id);
CREATE INDEX plans_machine ON plans(machine_id);
CREATE INDEX services_machine ON services(machine_id);
CREATE INDEX tickets_machine ON tickets(machine_id, status);
CREATE INDEX people_program ON people(program_id);
CREATE INDEX meets_program ON meets(program_id);
CREATE INDEX meets_start ON meets(start);
CREATE INDEX attendance_person ON attendance(person_id);
CREATE INDEX milestones_project ON milestones(project_id);
CREATE INDEX tasks_project ON tasks(project_id);
CREATE INDEX req_lines_req ON req_lines(req_id);
CREATE INDEX notices_user ON notices(user_id, read);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX stage_log_venture ON stage_log(venture_id);
