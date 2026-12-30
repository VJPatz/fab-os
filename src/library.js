// Knowledge base, checklists, notes on anything, and photo/file attachments.
import * as db from './db.js';
import { ApiError, api, bad, can } from './core.js';
import { yes, len, list, has, str, int, token, findAll, span, Day } from './util.js';
import { collect } from './stock.js';
import { putBlob, dropBlob } from './backup.js';

export const ARTICLE = {
  title: c => c.text('title', 'Title', { required: true, max: 160 }),
  kind: c => c.pick('kind', ['sop', 'safety', 'guide', 'lesson'], 'guide'),
  body: c => c.text('body', undefined, { max: 60000 }),
  tags: c => c.text('tags', undefined, { max: 200 }),
  machine_id: c => c.ref('machine_id', 'machines', 'machine'),
  project_id: c => c.ref('project_id', 'projects', 'project'),
  must_read: c => c.flag('must_read'),
  active: c => c.flag('active', 1),
};

export function articles(c) {
  return c.all(
    `SELECT a.id,a.title,a.kind,a.tags,a.machine_id,a.project_id,a.must_read,a.version,a.updated,u.name AS author,m.name AS machine,p.name AS project,
        SUBSTR(a.body,1,220) AS peek, (SELECT version FROM reads WHERE article_id=a.id AND user_id=?) AS read_version FROM articles a
        LEFT JOIN users u ON u.id=a.author_id LEFT JOIN machines m ON m.id=a.machine_id LEFT JOIN projects p ON p.id=a.project_id WHERE a.active=1 ORDER BY a.updated DESC`,
    c.user.id,
  );
}
api('GET', '/api/articles', 'view', articles);

export function article(c, id) {
  const a = c.one(
    `SELECT a.*, u.name AS author, m.name AS machine, p.name AS project, (SELECT version FROM reads WHERE article_id=a.id AND user_id=?) AS read_version
        FROM articles a LEFT JOIN users u ON u.id=a.author_id LEFT JOIN machines m ON m.id=a.machine_id LEFT JOIN projects p ON p.id=a.project_id WHERE a.id=?`,
    c.user.id,
    id,
  );
  if (!yes(a)) {
    throw new ApiError(404, 'That page no longer exists.');
  }
  if (can(c.user, 'library.edit')) {
    a.readers = c.all(
      'SELECT u.id,u.name,r.version,r.ts FROM users u LEFT JOIN reads r ON r.user_id=u.id AND r.article_id=? WHERE u.active=1 ORDER BY u.name',
      id,
    );
  }
  return a;
}
api('GET', '/api/articles/{id}', 'view', article);

export function article_add(c) {
  const data = collect(c, ARTICLE, false);
  if (data.kind !== 'lesson') {
    c.need('library.edit');
  }
  if (!can(c.user, 'library.edit')) {
    data.must_read = 0;
  }
  const id_ = c.insert('articles', { author_id: c.user.id, created: db.now(), updated: db.now(), ...data });
  c.log('created', 'article', id_, `Wrote “${data.title}”`);
  if (yes(data.must_read)) {
    c.notify(
      c.all('SELECT id FROM users WHERE active=1').map(u => u.id),
      `Please read: ${data.title}`,
      `/library/${id_}`,
    );
  }
  return article(c, id_);
}
api('POST', '/api/articles', 'library.lesson', article_add);

export function article_edit(c, id) {
  const a = c.get('articles', id, 'page');
  if (a.author_id !== c.user.id || a.kind !== 'lesson') {
    c.need('library.edit');
  }
  const data = collect(c, ARTICLE, true);
  if (!can(c.user, 'library.edit')) {
    delete data['must_read'];
    if ((data.kind ?? 'lesson') !== 'lesson') {
      throw new ApiError(403, 'You can only write lessons.');
    }
  }
  if ((data.body ?? a.body) !== a.body) {
    data.version = a.version + 1;
  }
  c.update('articles', id, { updated: db.now(), ...data });
  c.log('changed', 'article', id, `Edited “${a.title}”`);
  return article(c, id);
}
api('PATCH', '/api/articles/{id}', 'library.lesson', article_edit);

export function article_read(c, id) {
  const a = c.get('articles', id, 'page');
  c.run(
    'INSERT INTO reads VALUES(?,?,?,?) ON CONFLICT(article_id,user_id) DO UPDATE SET version=excluded.version,ts=excluded.ts',
    id,
    c.user.id,
    a.version,
    db.now(),
  );
  c.log('read', 'article', id, `${c.user.name} confirmed reading “${a.title}” v${a.version}`);
  return { ok: true };
}
api('POST', '/api/articles/{id}/read', 'view', article_read);

// ----------------------------------------------------------------- checklists
export function period(cadence) {
  const t = Day.today();
  return cadence === 'weekly' ? t.plus(-span.days(t.weekday())).iso() : t.iso();
}

export function checklists(c) {
  let r;
  const out = c.all("SELECT * FROM checklists WHERE active=1 ORDER BY CASE cadence WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END, id");
  for (const k of list(out)) {
    k.steps = JSON.parse(k.steps);
    k.day = period(k.cadence);
    r = c.one('SELECT ch.*, u.name AS who FROM checks ch LEFT JOIN users u ON u.id=ch.user_id WHERE checklist_id=? AND day=?', k.id, k.day);
    k.ticks = yes(r) ? JSON.parse(r.ticks) : {};
    [k.done_at, k.who] = yes(r) ? [r.done_at, r.who] : [null, null];
    k.history = c.all(
      'SELECT day,done_at,u.name AS who FROM checks ch LEFT JOIN users u ON u.id=ch.user_id WHERE checklist_id=? ORDER BY day DESC LIMIT 14',
      k.id,
    );
  }
  return out;
}
api('GET', '/api/checklists', 'view', checklists);

export function clean_steps(c) {
  let steps = c.body.steps ?? null;
  if (typeof steps === 'string') {
    steps = steps.split(/\r?\n/);
  }
  steps = list(steps || [])
    .filter(s => yes(str(s).trim()))
    .map(s => str(s).trim().slice(0, 200));
  if (!yes(steps) || len(steps) > 60) {
    bad('Add between 1 and 60 steps, one per line.', { field: 'steps' });
  }
  return JSON.stringify(steps);
}

export function checklist_add(c) {
  const id_ = c.insert('checklists', {
    title: c.text('title', 'Title', { required: true, max: 120 }),
    cadence: c.pick('cadence', ['daily', 'weekly', 'as-needed'], 'daily'),
    steps: clean_steps(c),
  });
  c.log('created', 'checklist', id_, `Added checklist ${c.text('title')}`);
  return { id: id_ };
}
api('POST', '/api/checklists', 'checklist.edit', checklist_add);

export function checklist_edit(c, id) {
  c.get('checklists', id, 'checklist');
  const data = collect(
    c,
    {
      title: c => c.text('title', 'Title', { required: true, max: 120 }),
      cadence: c => c.pick('cadence', ['daily', 'weekly', 'as-needed']),
      steps: clean_steps,
      active: c => c.flag('active'),
    },
    true,
  );
  if (has(data, 'steps')) {
    c.run('DELETE FROM checks WHERE checklist_id=? AND done_at IS NULL', id);
  }
  c.update('checklists', id, data);
  c.log('changed', 'checklist', id, 'Edited a checklist');
  return { ok: true };
}
api('PATCH', '/api/checklists/{id}', 'checklist.edit', checklist_edit);

export function checklist_tick(c, id) {
  const k = c.get('checklists', id, 'checklist');
  const n = len(JSON.parse(k.steps));
  const step = c.num('step', 'Step', { required: true, min: 0, max: n - 1, whole: true });
  const day = period(k.cadence);
  c.run('INSERT OR IGNORE INTO checks(checklist_id,day,user_id) VALUES(?,?,?)', id, day, c.user.id);
  const r = c.one('SELECT * FROM checks WHERE checklist_id=? AND day=?', id, day);
  const ticks = JSON.parse(r.ticks);
  if (c.flag('on', 1)) {
    ticks[str(step)] = c.user.name;
  } else {
    delete ticks[str(step)];
  }
  const full = len(ticks) === n;
  c.update('checks', r.id, { ticks: JSON.stringify(ticks), done_at: yes(full) ? r.done_at || db.now() : null, user_id: c.user.id });
  if (yes(full) && !yes(r.done_at)) {
    c.log('finished', 'checklist', id, `Finished “${k.title}”`);
  }
  return { ticks, done: full };
}
api('POST', '/api/checklists/{id}/tick', 'checks', checklist_tick);

// ---------------------------------------------------------------------- notes
export const ENTITIES = {
  item: 'items',
  machine: 'machines',
  project: 'projects',
  program: 'programs',
  venture: 'ventures',
  person: 'people',
  ticket: 'tickets',
  req: 'reqs',
  meet: 'meets',
  article: 'articles',
  lab: null,
};

export function check_entity(c, entity, id_) {
  if (!has(ENTITIES, entity)) {
    bad('Unknown record type.');
  }
  if (entity === 'venture') {
    c.need('venture.view');
  }
  if (entity === 'person') {
    c.need('program.run');
  }
  const t = ENTITIES[entity];
  if (yes(t) && !c.val(`SELECT 1 FROM ${t} WHERE id=?`, id_)) {
    throw new ApiError(404, 'That record no longer exists.');
  }
}

export function notes(c, entity, id) {
  check_entity(c, entity, int(id));
  return c.all(
    'SELECT n.*, u.name AS who, u.color FROM notes n LEFT JOIN users u ON u.id=n.user_id WHERE entity=? AND entity_id=? ORDER BY n.id DESC LIMIT 200',
    entity,
    id,
  );
}
api('GET', '/api/notes/{entity}/{id}', 'view', notes);

export function note_add(c, entity, id) {
  let link;
  id = int(id);
  check_entity(c, entity, id);
  const body = c.text('body', 'Note', { required: true, max: 6000 });
  const kind = c.pick('kind', ['note', 'mentoring', 'handover', 'decision'], 'note');
  const nid = c.insert('notes', { entity, entity_id: id, kind, user_id: c.user.id, ts: db.now(), body });
  if (entity === 'person') {
    c.update('people', id, { last_touch: db.now() });
  }
  const tagged = new Set(findAll(/@([\w.\-]+)/, body).map(m => m.toLowerCase()));
  if (yes(tagged)) {
    link = { item: 'items', machine: 'machines', project: 'projects', venture: 'ventures', article: 'library', req: 'buying' }[entity] ?? null;
    for (const u of c.all('SELECT id,username FROM users WHERE active=1')) {
      if (has(tagged, u.username.toLowerCase())) {
        c.notify([u.id], `${c.user.name} mentioned you: ${body.slice(0, 90)}`, yes(link) ? `/${link}/${id}` : '/');
      }
    }
  }
  c.log('noted', entity, id, `Note: ${body.slice(0, 120)}`);
  return { id: nid };
}
api('POST', '/api/notes/{entity}/{id}', 'view', note_add);

export function note_del(c, id) {
  const n = c.get('notes', id, 'note');
  if (n.user_id !== c.user.id && !can(c.user, 'item.edit')) {
    throw new ApiError(403, 'Only the author can delete this note.');
  }
  c.run('DELETE FROM notes WHERE id=?', id);
  c.log('removed', n.entity, n.entity_id, 'Deleted a note');
  return { ok: true };
}
api('DELETE', '/api/notes/{id}', 'view', note_del);

export function files(c, entity, id) {
  check_entity(c, entity, int(id));
  return c.all(
    'SELECT f.id,f.name,f.mime,f.size,f.ts,u.name AS who FROM files f LEFT JOIN users u ON u.id=f.user_id WHERE entity=? AND entity_id=? ORDER BY f.id DESC',
    entity,
    id,
  );
}
api('GET', '/api/files/{entity}/{id}', 'view', files);

// ---------------------------------------------------------------- attachments
const PLAIN = {
  '.stl': 'model/stl',
  '.dxf': 'application/dxf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.ino': 'text/plain',
  '.gcode': 'text/plain',
  '.step': 'application/step',
  '.3mf': 'application/octet-stream',
  '.zip': 'application/zip',
  '.xlsx': 'application/octet-stream',
  '.docx': 'application/octet-stream',
  '.pptx': 'application/octet-stream',
};
const starts = (data, sig, at = 0) => sig.every((b, i) => data[at + i] === b);
/** Trust the bytes, not the name. */
function sniff(name, data) {
  if (starts(data, [0xff, 0xd8, 0xff])) return ['image/jpeg', '.jpg'];
  if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return ['image/png', '.png'];
  if (starts(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) return ['application/pdf', '.pdf'];
  if (starts(data, [0x52, 0x49, 0x46, 0x46]) && starts(data, [0x57, 0x45, 0x42, 0x50], 8)) return ['image/webp', '.webp'];
  const ext = (/\.[^.\/]+$/.exec(name.toLowerCase()) || [''])[0];
  if (PLAIN[ext]) return [PLAIN[ext], ext];
  throw new ApiError(415, 'Use a photo (JPG, PNG, WebP), PDF, STL, DXF, STEP, 3MF, Arduino, Office, text or ZIP file.');
}

export function file_add(c, entity, id) {
  check_entity(c, entity, id);
  if (!c.files.length) bad('Choose a file.');
  const ids = [];
  for (const [name, data] of c.files) {
    if (!data.length) bad('That file is empty.');
    if (data.length > 10 * 2 ** 20) throw new ApiError(413, 'That file is too large. The limit is 10 MB.');
    const [mime, ext] = sniff(name, data),
      path = token(16) + ext;
    putBlob(c, path, data);
    const safe =
      name
        .split(/[\\/]/)
        .pop()
        .replace(/[^\p{L}\p{N}_.\- ()]/gu, '_')
        .slice(0, 120) || 'file' + ext;
    ids.push(c.insert('files', { entity, entity_id: id, name: safe, mime, size: data.length, path, user_id: c.user.id, ts: db.now() }));
    c.log('attached', entity, id, `Attached ${safe}`);
  }
  return { ids };
}
api('POST', '/api/files/{entity}/{id}', 'view', file_add);

export function file_del(c, id) {
  const f = c.get('files', id, 'file');
  if (f.user_id !== c.user.id && !can(c.user, 'item.edit')) throw new ApiError(403, 'Only the person who added this can remove it.');
  c.run('DELETE FROM files WHERE id=?', id);
  dropBlob(c, f.path);
  c.log('removed', f.entity, f.entity_id, `Removed ${f.name}`);
  return { ok: true };
}
api('DELETE', '/api/files/{id}', 'view', file_del);
