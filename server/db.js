import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import Database from 'better-sqlite3';
import { DATA_DIR, UPLOAD_DIR, THUMB_DIR, DB_PATH, AVATAR_DIR } from './config.js';

for (const dir of [DATA_DIR, UPLOAD_DIR, THUMB_DIR, AVATAR_DIR]) fs.mkdirSync(dir, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// Every save someone makes is one "change". While a change is going on, this
// holds its number, so the history triggers below know what to file it under.
export const changeContext = new AsyncLocalStorage();
db.function('audit_cs', () => changeContext.getStore()?.cs ?? null);

// Each entry runs once, in order. Add new ones at the end; never edit old ones.
const migrations = [
  `
  CREATE TABLE people (
    id INTEGER PRIMARY KEY,
    first_name TEXT NOT NULL DEFAULT '',
    middle_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '',
    maiden_name TEXT NOT NULL DEFAULT '',
    nickname TEXT NOT NULL DEFAULT '',
    sex TEXT NOT NULL DEFAULT 'U',
    birth_date TEXT NOT NULL DEFAULT '',
    birth_place TEXT NOT NULL DEFAULT '',
    death_date TEXT NOT NULL DEFAULT '',
    death_place TEXT NOT NULL DEFAULT '',
    burial_place TEXT NOT NULL DEFAULT '',
    occupation TEXT NOT NULL DEFAULT '',
    living INTEGER NOT NULL DEFAULT 0,
    bio TEXT NOT NULL DEFAULT '',
    photo_doc_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE parent_child (
    parent_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    child_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (parent_id, child_id),
    CHECK (parent_id <> child_id)
  );
  CREATE INDEX parent_child_child ON parent_child(child_id);

  CREATE TABLE partnerships (
    id INTEGER PRIMARY KEY,
    person1_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    person2_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'married',
    start_date TEXT NOT NULL DEFAULT '',
    start_place TEXT NOT NULL DEFAULT '',
    end_date TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    UNIQUE (person1_id, person2_id),
    CHECK (person1_id < person2_id)
  );

  CREATE TABLE documents (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    doc_type TEXT NOT NULL DEFAULT 'other',
    date_text TEXT NOT NULL DEFAULT '',
    year INTEGER,
    place TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL,
    original_name TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    is_private INTEGER NOT NULL DEFAULT 0,
    transcription TEXT NOT NULL DEFAULT '',
    ai_summary TEXT NOT NULL DEFAULT '',
    ai_facts TEXT NOT NULL DEFAULT '[]',
    ai_people TEXT NOT NULL DEFAULT '[]',
    ai_status TEXT NOT NULL DEFAULT 'none',
    ai_error TEXT NOT NULL DEFAULT '',
    ai_updated_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE document_people (
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, person_id)
  );
  CREATE INDEX document_people_person ON document_people(person_id);

  CREATE VIRTUAL TABLE documents_fts USING fts5(
    title, description, transcription, ai_summary, place,
    content='documents', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER documents_ai AFTER INSERT ON documents BEGIN
    INSERT INTO documents_fts(rowid, title, description, transcription, ai_summary, place)
    VALUES (new.id, new.title, new.description, new.transcription, new.ai_summary, new.place);
  END;
  CREATE TRIGGER documents_ad AFTER DELETE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, description, transcription, ai_summary, place)
    VALUES ('delete', old.id, old.title, old.description, old.transcription, old.ai_summary, old.place);
  END;
  CREATE TRIGGER documents_au AFTER UPDATE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, description, transcription, ai_summary, place)
    VALUES ('delete', old.id, old.title, old.description, old.transcription, old.ai_summary, old.place);
    INSERT INTO documents_fts(rowid, title, description, transcription, ai_summary, place)
    VALUES (new.id, new.title, new.description, new.transcription, new.ai_summary, new.place);
  END;

  CREATE TABLE leads (
    id INTEGER PRIMARY KEY,
    person_id INTEGER REFERENCES people(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    record_type TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'medium',
    status TEXT NOT NULL DEFAULT 'new',
    job_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX leads_person_url ON leads(person_id, url);

  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    target_id INTEGER,
    status TEXT NOT NULL DEFAULT 'queued',
    input TEXT NOT NULL DEFAULT '{}',
    progress TEXT NOT NULL DEFAULT '[]',
    result TEXT,
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX jobs_kind_target ON jobs(kind, target_id);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // Family accounts, who added what, and a record of AI spending.
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TEXT
  );

  ALTER TABLE people ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE documents ADD COLUMN uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE jobs ADD COLUMN user_id INTEGER;

  CREATE TABLE ai_usage (
    id INTEGER PRIMARY KEY,
    job_id TEXT,
    kind TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    web_searches INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX ai_usage_created ON ai_usage(created_at);
  `,

  // 3: the AI's reading memory. Every file the AI reads is saved here under a
  // fingerprint of the file itself (SHA-256), so the same file is never sent to
  // the AI twice unless an editor asks for it. Rows stay even if the document
  // is deleted, so uploading the same file again later costs nothing.
  `
  ALTER TABLE documents ADD COLUMN file_hash TEXT NOT NULL DEFAULT '';
  CREATE INDEX documents_file_hash ON documents(file_hash);

  CREATE TABLE ai_memory (
    file_hash TEXT PRIMARY KEY,
    document_id INTEGER,
    model TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL,
    cost REAL NOT NULL DEFAULT 0,
    times_read INTEGER NOT NULL DEFAULT 1,
    times_reused INTEGER NOT NULL DEFAULT 0,
    read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_reused_at TEXT
  );
  `,

  // 4: name changes, more kinds of relationships, profile photos,
  // photos where nobody knows who is in them yet, and family notes on papers.
  `
  ALTER TABLE people ADD COLUMN other_names TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE people ADD COLUMN avatar_file TEXT NOT NULL DEFAULT '';

  ALTER TABLE partnerships ADD COLUMN end_reason TEXT NOT NULL DEFAULT '';
  UPDATE partnerships SET kind = 'married', end_reason = 'divorced' WHERE kind = 'divorced';

  ALTER TABLE parent_child ADD COLUMN kind TEXT NOT NULL DEFAULT 'birth';

  ALTER TABLE documents ADD COLUMN needs_names INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE document_notes (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX document_notes_doc ON document_notes(document_id);
  `,

  // 5: links between people can be a guess, with a note saying why, and
  // people get a list of the places they lived.
  `
  ALTER TABLE people ADD COLUMN residences TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE parent_child ADD COLUMN guess INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE parent_child ADD COLUMN guess_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE partnerships ADD COLUMN guess INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE partnerships ADD COLUMN guess_note TEXT NOT NULL DEFAULT '';
  `,

  // 6: family tree files brought in from Ancestry and the like. Which record in
  // which file became which person (so bringing in the same tree again updates
  // instead of adding everyone twice), and people who might be the same person.
  `
  CREATE TABLE import_sources (
    tree_key TEXT NOT NULL,
    xref TEXT NOT NULL,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL DEFAULT '',
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tree_key, xref)
  );
  CREATE INDEX import_sources_person ON import_sources(person_id);

  CREATE TABLE merge_suggestions (
    id INTEGER PRIMARY KEY,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    other_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    score INTEGER NOT NULL DEFAULT 0,
    reasons TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (person_id, other_id)
  );
  CREATE INDEX merge_suggestions_other ON merge_suggestions(other_id);
  `,

  // 7: the history of every change, so editors can see who did what and undo it.
  `
  CREATE TABLE changesets (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    who TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    client TEXT NOT NULL DEFAULT '',
    undoes INTEGER,
    undone_by INTEGER
  );
  CREATE TABLE change_log (
    id INTEGER PRIMARY KEY,
    changeset INTEGER NOT NULL,
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    op TEXT NOT NULL,
    old TEXT,
    new TEXT,
    p1 INTEGER,
    p2 INTEGER,
    doc INTEGER
  );
  CREATE INDEX change_log_cs ON change_log(changeset);
  CREATE INDEX change_log_row ON change_log(tbl, row_key);
  CREATE INDEX change_log_p1 ON change_log(p1);
  CREATE INDEX change_log_p2 ON change_log(p2);
  CREATE INDEX change_log_doc ON change_log(doc);
  CREATE TABLE trash_files (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    deleted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  `,

  // 8: "Is this their other parent?" suggestions someone said no to.
  `
  CREATE TABLE parent_hint_skips (
    child_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    parent_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (child_id, parent_id)
  );
  `,

  // 9: the site is now called "Nana's Archive". A site still on the old
  // name gets the new one; a name someone picked themselves stays.
  `
  UPDATE settings SET value = 'Nana''s Archive' WHERE key = 'site_title' AND value = 'Our Family Archive';
  `,
];

function migrate() {
  const current = db.pragma('user_version', { simple: true });
  for (let i = current; i < migrations.length; i++) {
    db.transaction(() => {
      db.exec(migrations[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}
migrate();

// What the history keeps. "quiet" columns change on their own (timestamps, the
// AI's progress) and don't count as a change by themselves. "refs" say which
// people and paper a row is about, so each page can show its own history.
export const AUDIT_TABLES = {
  people: { quiet: ['created_at', 'updated_at'], refs: { p1: 'id' } },
  parent_child: { refs: { p1: 'parent_id', p2: 'child_id' } },
  partnerships: { refs: { p1: 'person1_id', p2: 'person2_id' } },
  documents: {
    quiet: ['created_at', 'updated_at', 'ai_status', 'ai_error', 'ai_updated_at', 'has_thumb', 'width', 'height', 'file_hash'],
    refs: { doc: 'id' },
  },
  document_people: { refs: { p1: 'person_id', doc: 'document_id' } },
  document_notes: { refs: { doc: 'document_id' } },
  leads: { refs: { p1: 'person_id' } },
  import_sources: { quiet: ['imported_at', 'file_name'], refs: { p1: 'person_id' } },
  merge_suggestions: { refs: { p1: 'person_id', p2: 'other_id' } },
  settings: { only: "key != 'join_code'" },
  users: { quiet: ['last_seen_at', 'created_at'], refs: { p1: 'person_id' } },
};
// Never copied into the history.
const SECRET_COLUMNS = /hash|password|secret|token|session/i;

export function auditColumns(tbl) {
  return db.prepare(`PRAGMA table_info(${tbl})`).all().filter((c) => !SECRET_COLUMNS.test(c.name));
}

// Made fresh at every start, so columns added later are always included.
function installHistoryTriggers() {
  for (const [tbl, cfg] of Object.entries(AUDIT_TABLES)) {
    const cols = auditColumns(tbl);
    const names = cols.map((c) => c.name);
    const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const obj = (r) => `json_object(${names.map((n) => `'${n}', ${r}.${n}`).join(', ')})`;
    const key = (r) => (pk.length === 1 ? `CAST(${r}.${pk[0]} AS TEXT)` : `json_array(${pk.map((n) => `${r}.${n}`).join(', ')})`);
    const refs = (r) => ['p1', 'p2', 'doc'].map((k) => (cfg.refs?.[k] ? `${r}.${cfg.refs[k]}` : 'NULL')).join(', ');
    const loud = names.filter((n) => !(cfg.quiet || []).includes(n));
    const changed = loud.map((n) => `old.${n} IS NOT new.${n}`).join(' OR ');
    const only = (r) => (cfg.only ? ` AND ${cfg.only.replace(/\bkey\b/g, `${r}.key`)}` : '');
    const insert = (op, oldJ, newJ, r) => `INSERT INTO change_log(changeset, tbl, row_key, op, old, new, p1, p2, doc)
      VALUES (audit_cs(), '${tbl}', ${key(r)}, '${op}', ${oldJ}, ${newJ}, ${refs(r)});`;
    db.exec(`
      DROP TRIGGER IF EXISTS history_${tbl}_insert;
      DROP TRIGGER IF EXISTS history_${tbl}_update;
      DROP TRIGGER IF EXISTS history_${tbl}_delete;
      CREATE TRIGGER history_${tbl}_insert AFTER INSERT ON ${tbl} WHEN audit_cs() IS NOT NULL${only('new')} BEGIN
        ${insert('insert', 'NULL', obj('new'), 'new')}
      END;
      CREATE TRIGGER history_${tbl}_update AFTER UPDATE ON ${tbl} WHEN audit_cs() IS NOT NULL AND (${changed})${only('new')} BEGIN
        ${insert('update', obj('old'), obj('new'), 'new')}
      END;
      CREATE TRIGGER history_${tbl}_delete AFTER DELETE ON ${tbl} WHEN audit_cs() IS NOT NULL${only('old')} BEGIN
        ${insert('delete', obj('old'), 'NULL', 'old')}
      END;`);
  }
}
installHistoryTriggers();
// Changes that ended up saving nothing.
db.prepare('DELETE FROM changesets WHERE NOT EXISTS (SELECT 1 FROM change_log WHERE changeset = changesets.id)').run();

// Any AI work that was running when the server stopped will never finish.
db.prepare(`UPDATE jobs SET status = 'error', error = 'The server restarted before this finished. Please try again.',
  updated_at = CURRENT_TIMESTAMP WHERE status IN ('queued', 'running')`).run();
// Papers it had already read before (an editor asked for a second read) go back to done.
db.prepare(`UPDATE documents SET ai_error = 'The server restarted before the AI finished. Please try again.',
  ai_status = CASE WHEN ai_updated_at IS NULL THEN 'error' ELSE 'done' END
  WHERE ai_status IN ('queued', 'running')`).run();

// What the site is called until someone changes it in Settings.
export const DEFAULT_TITLE = "Nana's Archive";

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(`INSERT INTO settings(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value ?? ''));
}

export function parseJSON(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// Pulls a 4 digit year out of free text dates like "abt. 1890" or "12 Mar 1902".
export function extractYear(text) {
  const m = String(text || '').match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  return m ? Number(m[1]) : null;
}
