-- Program management: what a program aims for, its plan, what could go wrong, who helps, and what it costs.
-- Runs once, both on a new database and on one made by version 2. It only adds; nothing existing changes.
ALTER TABLE programs ADD COLUMN success TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN budget REAL;
ALTER TABLE tasks ADD COLUMN program_id INTEGER REFERENCES programs(id) ON DELETE CASCADE;
ALTER TABLE reqs ADD COLUMN program_id INTEGER REFERENCES programs(id);
CREATE TABLE goals(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual', target REAL NOT NULL CHECK(target>0), actual REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT '', updated TEXT);
CREATE TABLE phases(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, title TEXT NOT NULL,
  start TEXT NOT NULL, due TEXT NOT NULL, done_at TEXT);
CREATE TABLE risks(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN('risk','issue','decision')), title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'medium' CHECK(level IN('low','medium','high')), owner_id INTEGER REFERENCES users(id), due TEXT,
  outcome TEXT NOT NULL DEFAULT '', by_id INTEGER REFERENCES users(id), created TEXT NOT NULL, closed_at TEXT, closed_by INTEGER REFERENCES users(id));
CREATE TABLE partners(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other', status TEXT NOT NULL DEFAULT 'talking' CHECK(status IN('talking','agreed','active','ended')),
  gives TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE spends(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, title TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount>0), day TEXT NOT NULL, by_id INTEGER REFERENCES users(id));
CREATE TABLE updates(
  id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, ts TEXT NOT NULL,
  call TEXT NOT NULL CHECK(call IN('good','watch','risk')), done TEXT NOT NULL, next TEXT NOT NULL DEFAULT '', win TEXT NOT NULL DEFAULT '',
  user_id INTEGER REFERENCES users(id));
CREATE INDEX goals_program ON goals(program_id);
CREATE INDEX phases_program ON phases(program_id);
CREATE INDEX risks_program ON risks(program_id, closed_at);
CREATE INDEX partners_program ON partners(program_id);
CREATE INDEX spends_program ON spends(program_id);
CREATE INDEX updates_program ON updates(program_id, ts);
CREATE INDEX tasks_program ON tasks(program_id);
CREATE INDEX projects_program ON projects(program_id);
CREATE INDEX reqs_program ON reqs(program_id);
CREATE INDEX reqs_project ON reqs(project_id);
