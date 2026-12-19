// The history of every change: who did it, when, what it was, and undoing it.
//
// Database triggers (see db.js) copy each row before and after it changes into
// change_log. Everything one save does (one request, or one AI job) is grouped
// under one "changeset", so undoing it puts back everything it did together.
import fs from 'node:fs';
import path from 'node:path';
import { db, changeContext, AUDIT_TABLES, auditColumns, parseJSON } from '../db.js';
import { AVATAR_DIR } from '../config.js';
import { displayName, httpError } from './people.js';
import { removeStoredFiles } from './files.js';
import { broadcast } from './live.js';
import { asPersonRow } from '../auth.js';

/* ---------- Starting and finishing a change ---------- */

export function whoOf(req) {
  if (req.user) return req.user.display_name || req.user.username || 'Someone';
  const as = asPersonRow(req);
  if (as) return `${displayName(as)}${req.isEditor ? ' (editor password)' : ''}`;
  if (req.isEditor) return 'Someone with the edit password';
  return 'A visitor';
}

const insertChangeset = db.prepare('INSERT INTO changesets(user_id, who, action, client) VALUES (?, ?, ?, ?)');

export function beginChange({ userId = null, who = '', action = '', client = '' } = {}) {
  const cs = Number(insertChangeset.run(userId, who, String(action).slice(0, 200), String(client).slice(0, 64)).lastInsertRowid);
  return { cs, userId, who, client, summary: '' };
}

// After a save: drop it if nothing changed, otherwise tell every open page.
export function endChange(ctx) {
  if (!ctx || ctx.ended) return;
  ctx.ended = true;
  const tables = db.prepare('SELECT DISTINCT tbl FROM change_log WHERE changeset = ?').all(ctx.cs).map((r) => r.tbl);
  if (!tables.length) {
    db.prepare('DELETE FROM changesets WHERE id = ?').run(ctx.cs);
    return;
  }
  db.prepare('UPDATE changesets SET who = ?, summary = ? WHERE id = ?').run(ctx.who, ctx.summary || '', ctx.cs);
  const people = new Set();
  const docs = new Set();
  for (const r of db.prepare('SELECT DISTINCT p1, p2, doc FROM change_log WHERE changeset = ? LIMIT 400').all(ctx.cs)) {
    if (r.p1) people.add(r.p1);
    if (r.p2) people.add(r.p2);
    if (r.doc) docs.add(r.doc);
  }
  broadcast({ cs: ctx.cs, who: ctx.who, client: ctx.client, tables, people: [...people].slice(0, 200), docs: [...docs].slice(0, 200) });
}

// Lets a route give its change a friendlier name, or say who did it.
export function setChangeInfo({ who, summary } = {}) {
  const ctx = changeContext.getStore();
  if (!ctx) return;
  if (who) ctx.who = who;
  if (summary) ctx.summary = String(summary).slice(0, 300);
}

// Every request that can change something is one change.
export function historyMiddleware(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const ctx = beginChange({
    userId: req.user?.id ?? null,
    who: whoOf(req),
    action: `${req.method} ${req.originalUrl.split('?')[0]}`,
    client: req.get('X-Client') || '',
  });
  req.change = ctx;
  const finish = () => {
    try {
      endChange(ctx);
    } catch (err) {
      console.error('Could not finish a change:', err);
    }
  };
  res.on('finish', finish);
  res.on('close', finish);
  changeContext.run(ctx, next);
}

// Upload handling loses track of which change it belongs to, so this puts it back.
export const keepChange = (mw) => (req, res, next) => mw(req, res, (err) => {
  if (req.change) changeContext.run(req.change, () => next(err));
  else next(err);
});

// Work that happens outside a request (the AI reading papers, say) is its own change.
export function runAsChange(info, fn) {
  const ctx = beginChange(info);
  return changeContext.run(ctx, async () => {
    try {
      return await fn();
    } finally {
      try {
        endChange(ctx);
      } catch (err) {
        console.error('Could not finish a change:', err);
      }
    }
  });
}

/* ---------- Files kept for a while after they're removed, so undo can bring them back ---------- */

export function trashFile(name, kind) {
  if (name) db.prepare('INSERT OR REPLACE INTO trash_files(name, kind) VALUES (?, ?)').run(String(name), kind);
}

export function emptyOldTrash(days = 90) {
  const rows = db.prepare("SELECT * FROM trash_files WHERE deleted_at < datetime('now', ?)").all(`-${days} days`);
  for (const r of rows) {
    const used = r.kind === 'avatar'
      ? db.prepare('SELECT 1 FROM people WHERE avatar_file = ?').get(r.name)
      : db.prepare('SELECT 1 FROM documents WHERE file_name = ?').get(r.name);
    if (!used) {
      if (r.kind === 'avatar') fs.rm(path.join(AVATAR_DIR, path.basename(r.name)), { force: true }, () => {});
      else removeStoredFiles(r.name);
    }
    db.prepare('DELETE FROM trash_files WHERE name = ?').run(r.name);
  }
}

/* ---------- Describing changes in plain words ---------- */

const FIELDS = {
  people: {
    first_name: 'First name', middle_name: 'Middle name', last_name: 'Last name', maiden_name: 'Maiden name', nickname: 'Nickname',
    sex: 'Sex', birth_date: 'Born', birth_place: 'Birth place', death_date: 'Died', death_place: 'Death place', burial_place: 'Buried',
    occupation: 'Work', living: 'Living', bio: 'Story', photo_doc_id: 'Profile photo', avatar_file: 'Profile photo',
    other_names: 'Other names', residences: 'Places they lived',
  },
  documents: {
    title: 'Title', description: 'Notes', doc_type: 'Kind', date_text: 'Date', place: 'Place', is_private: 'Private',
    transcription: 'Typed out text', ai_summary: 'Summary', ai_facts: 'Facts', ai_people: 'People the AI spotted',
    needs_names: 'Needs names', original_name: 'File name',
  },
  partnerships: {
    kind: 'Together as', start_date: 'From', start_place: 'Where', end_date: 'Ended', end_reason: 'How it ended', notes: 'Notes',
    guess: 'A guess', guess_note: 'Why we think so',
  },
  parent_child: { kind: 'Parent by', guess: 'A guess', guess_note: 'Why we think so' },
  document_notes: { text: 'Note' },
  leads: { status: 'Status', title: 'Title', summary: 'Summary', why: 'Why' },
  users: { person_id: 'Linked to', role: 'Role', display_name: 'Name', username: 'Sign in name' },
  settings: { value: 'Value' },
};
const SETTING_NAMES = {
  site_title: 'site name', site_intro: 'welcome message', root_person_id: 'person the tree opens on',
  ai_monthly_budget: 'AI monthly limit', ai_for_members: 'AI for family members', model_research: 'AI model',
  family_only: '"Family only" switch', join_code: 'family code', help_name: 'name to text for help', help_phone: 'number to text for help',
};
const PARENT_KIND = { birth: 'a parent', adopted: 'an adoptive parent', step: 'a stepparent', foster: 'a foster parent', guardian: 'a guardian' };

function makeNamer() {
  const people = new Map();
  const docs = new Map();
  const lastLogged = db.prepare('SELECT coalesce(new, old) AS j FROM change_log WHERE tbl = ? AND row_key = ? ORDER BY id DESC LIMIT 1');
  const person = (id) => {
    if (id === null || id === undefined) return 'someone';
    if (!people.has(id)) {
      let row = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
      if (!row) row = parseJSON(lastLogged.get('people', String(id))?.j, null);
      people.set(id, row ? displayName(row) : 'someone who was removed');
    }
    return people.get(id);
  };
  const doc = (id) => {
    if (id === null || id === undefined) return 'a paper';
    if (!docs.has(id)) {
      let row = db.prepare('SELECT title, original_name FROM documents WHERE id = ?').get(id);
      if (!row) row = parseJSON(lastLogged.get('documents', String(id))?.j, null);
      docs.set(id, row ? `"${row.title || row.original_name || 'Untitled'}"` : 'a removed paper');
    }
    return docs.get(id);
  };
  return { person, doc };
}

const same = (a, b) => (a ?? null) === (b ?? null) || String(a ?? '') === String(b ?? '');

function changedFields(tbl, o, w) {
  const labels = FIELDS[tbl] || {};
  const quiet = AUDIT_TABLES[tbl]?.quiet || [];
  const out = [];
  for (const k of Object.keys(w || {})) {
    if (quiet.includes(k) || !(k in labels) || same(o?.[k], w[k])) continue;
    if (!out.includes(labels[k])) out.push(labels[k]);
  }
  return out;
}

// One line for one row that changed, or null for behind the scenes rows.
function describeRow(r, n) {
  const o = parseJSON(r.old, null);
  const w = parseJSON(r.new, null);
  const x = w || o || {};
  const fields = r.op === 'update' ? changedFields(r.tbl, o, w) : [];
  const list = (f) => (f.length ? `: ${f.join(', ').toLowerCase()}` : '');
  switch (r.tbl) {
    case 'people':
      if (r.op === 'insert') return `Added ${displayName(x)}`;
      if (r.op === 'delete') return `Deleted ${displayName(x)}`;
      return fields.length ? `Changed ${displayName(x)}${list(fields)}` : null;
    case 'parent_child': {
      const p = n.person(x.parent_id);
      const c = n.person(x.child_id);
      if (r.op === 'insert') return `Linked ${p} as ${PARENT_KIND[x.kind] || 'a parent'} of ${c}`;
      if (r.op === 'delete') return `Removed the link between ${p} and ${c}`;
      return `Changed how ${p} and ${c} are linked`;
    }
    case 'partnerships': {
      const a = n.person(x.person1_id);
      const b = n.person(x.person2_id);
      if (r.op === 'insert') return `Linked ${a} and ${b} as a couple`;
      if (r.op === 'delete') return `Removed ${a} and ${b} as a couple`;
      return `Changed details for ${a} and ${b}${list(fields)}`;
    }
    case 'documents': {
      const t = `"${x.title || x.original_name || 'Untitled'}"`;
      if (r.op === 'insert') return `Added ${t}`;
      if (r.op === 'delete') return `Deleted ${t}`;
      return fields.length ? `Changed ${t}${list(fields)}` : null;
    }
    case 'document_people':
      if (r.op === 'insert') return `Tagged ${n.person(x.person_id)} in ${n.doc(x.document_id)}`;
      if (r.op === 'delete') return `Untagged ${n.person(x.person_id)} from ${n.doc(x.document_id)}`;
      return null;
    case 'document_notes':
      if (r.op === 'insert') return `Added a note on ${n.doc(x.document_id)}`;
      if (r.op === 'delete') return `Deleted a note on ${n.doc(x.document_id)}`;
      return `Changed a note on ${n.doc(x.document_id)}`;
    case 'leads':
      if (r.op === 'insert') return `Found a possible record for ${n.person(x.person_id)}`;
      if (r.op === 'delete') return `Removed a possible record for ${n.person(x.person_id)}`;
      return o?.status !== w?.status ? `Marked a record for ${n.person(x.person_id)} as ${w.status}` : `Changed a record for ${n.person(x.person_id)}`;
    case 'settings':
      return `Changed the ${SETTING_NAMES[x.key] || x.key.replace(/_/g, ' ')}`;
    case 'users':
      if (r.op === 'insert') return `${x.display_name || x.username} joined the site`;
      if (r.op === 'delete') return `Removed ${x.display_name || x.username}'s account`;
      if (!same(o?.person_id, w?.person_id)) return w?.person_id ? `Linked ${w.display_name || w.username}'s account to ${n.person(w.person_id)}` : `Unlinked ${w.display_name || w.username}'s account from the tree`;
      if (!same(o?.role, w?.role)) return `Made ${w.display_name || w.username} ${w.role === 'editor' ? 'an editor' : 'a family member'}`;
      return fields.length ? `Changed ${w.display_name || w.username}'s account` : null;
    default:
      return null;
  }
}

// Many rows of the same kind read better as a count.
const COUNTED = {
  'people:insert': ['Added a person', 'Added {n} people'],
  'people:delete': ['Deleted a person', 'Deleted {n} people'],
  'people:update': ['Changed a person', 'Changed {n} people'],
  'parent_child:insert': ['Made a parent and child link', 'Made {n} parent and child links'],
  'parent_child:delete': ['Removed a parent and child link', 'Removed {n} parent and child links'],
  'partnerships:insert': ['Linked a couple', 'Linked {n} couples'],
  'partnerships:delete': ['Removed a couple', 'Removed {n} couples'],
  'documents:insert': ['Added a paper or photo', 'Added {n} papers and photos'],
  'documents:update': ['Changed a paper or photo', 'Changed {n} papers and photos'],
  'documents:delete': ['Deleted a paper or photo', 'Deleted {n} papers and photos'],
  'document_people:insert': ['Tagged someone in a paper', 'Tagged people in papers {n} times'],
  'document_people:delete': ['Untagged someone', 'Untagged people {n} times'],
  'leads:insert': ['Found a possible record', 'Found {n} possible records'],
};

// Adding or deleting a person or paper is the headline; links that went with it come after.
const rank = (key) => (/^(people|documents):(insert|delete)$/.test(key) ? 0 : /^(people|documents|settings|users):/.test(key) ? 1 : 2);

function describeRows(rows, n) {
  const lines = [];
  for (const r of rows) {
    const text = describeRow(r, n);
    if (text && !lines.some((l) => l.text === text)) lines.push({ key: `${r.tbl}:${r.op}`, text });
  }
  lines.sort((a, b) => rank(a.key) - rank(b.key));
  if (lines.length <= 6) return lines.map((l) => l.text);
  const counts = new Map();
  for (const l of lines) counts.set(l.key, (counts.get(l.key) || 0) + 1);
  const out = [];
  let other = 0;
  for (const [key, count] of counts) {
    const words = COUNTED[key];
    if (words) out.push(count === 1 ? words[0] : words[1].replace('{n}', count));
    else other += count;
  }
  if (other) out.push(`${other} other change${other === 1 ? '' : 's'}`);
  return out;
}

/* ---------- Reading the history ---------- */

const ROW_LIMIT = 400;

function canUndo(c) {
  if (!c.undone_by) return true;
  const undo = db.prepare('SELECT undone_by FROM changesets WHERE id = ?').get(c.undone_by);
  return !undo || !!undo.undone_by;
}

function shapeChangeset(c, n) {
  const rows = db.prepare('SELECT * FROM change_log WHERE changeset = ? ORDER BY id LIMIT ?').all(c.id, ROW_LIMIT);
  const total = db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE changeset = ?').get(c.id).n;
  const lines = describeRows(rows, n);
  const undone = !!c.undone_by && !canUndo(c);
  return {
    id: c.id,
    at: c.at,
    who: c.who || 'Someone',
    user_id: c.user_id,
    title: c.summary || lines[0] || 'Behind the scenes changes',
    lines: c.summary ? lines : lines.slice(1),
    count: total,
    undoes: c.undoes,
    undone,
    can_undo: !undone,
  };
}

export function listHistory({ person = null, doc = null, userId = null, before = null, limit = 30 } = {}) {
  const where = ['EXISTS (SELECT 1 FROM change_log l WHERE l.changeset = c.id)'];
  const args = [];
  if (person) {
    where.push('c.id IN (SELECT changeset FROM change_log WHERE p1 = ? OR p2 = ?)');
    args.push(person, person);
  }
  if (doc) {
    where.push('c.id IN (SELECT changeset FROM change_log WHERE doc = ?)');
    args.push(doc);
  }
  if (userId) {
    where.push('c.user_id = ?');
    args.push(userId);
  }
  if (before) {
    where.push('c.id < ?');
    args.push(before);
  }
  const rows = db.prepare(`SELECT c.* FROM changesets c WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT ?`).all(...args, limit + 1);
  const n = makeNamer();
  const items = rows.slice(0, limit).map((c) => shapeChangeset(c, n));
  return { items, next: rows.length > limit ? items[items.length - 1].id : null };
}

const HIDE_VALUE = new Set(['ai_facts', 'ai_people']);

function showValue(tbl, field, v, n, row) {
  if (v === null || v === undefined || v === '') return '';
  if (tbl === 'people' && (field === 'other_names' || field === 'residences')) {
    const list = parseJSON(v, []);
    return list.map((x) => x.name || [x.address, x.place].filter(Boolean).join(', ') || x.note).filter(Boolean).join('; ');
  }
  if (field === 'living') return v ? 'Yes' : 'No, passed away';
  if (field === 'is_private' || field === 'guess' || field === 'needs_names') return v ? 'Yes' : 'No';
  if (field === 'sex') return { M: 'Male', F: 'Female', U: 'Not known' }[v] || v;
  if (field === 'person_id' || (tbl === 'settings' && row?.key === 'root_person_id')) return n.person(Number(v));
  if (field === 'avatar_file' || field === 'photo_doc_id') return 'A photo';
  if (HIDE_VALUE.has(field)) return '(updated)';
  const s = String(v);
  return s.length > 600 ? `${s.slice(0, 600)}…` : s;
}

// Every row of one change, with what each field was before and after.
export function changeDetail(csId) {
  const c = db.prepare('SELECT * FROM changesets WHERE id = ?').get(csId);
  if (!c) throw httpError(404, 'That change is not in the history.');
  const n = makeNamer();
  const rows = db.prepare('SELECT * FROM change_log WHERE changeset = ? ORDER BY id LIMIT ?').all(csId, ROW_LIMIT);
  const entries = [];
  for (const r of rows) {
    const what = describeRow(r, n);
    if (!what) continue;
    const o = parseJSON(r.old, null);
    const w = parseJSON(r.new, null);
    const fields = [];
    if (r.op === 'update') {
      const labels = FIELDS[r.tbl] || {};
      const quiet = AUDIT_TABLES[r.tbl]?.quiet || [];
      for (const k of Object.keys(w || {})) {
        if (quiet.includes(k) || !(k in labels) || same(o?.[k], w[k])) continue;
        if (fields.some((f) => f.label === labels[k])) continue;
        fields.push({ label: r.tbl === 'settings' ? SETTING_NAMES[w.key] || w.key : labels[k], before: showValue(r.tbl, k, o?.[k], n, o), after: showValue(r.tbl, k, w[k], n, w) });
      }
    }
    entries.push({ id: r.id, tbl: r.tbl, op: r.op, what, fields, can_restore: r.op === 'update' && r.tbl !== 'users' });
  }
  const total = db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE changeset = ?').get(csId).n;
  return { change: shapeChangeset(c, n), entries, more: Math.max(0, total - rows.length) };
}

/* ---------- Undo ---------- */

const META = new Map();
function meta(tbl) {
  if (!AUDIT_TABLES[tbl]) return null;
  if (!META.has(tbl)) {
    const cols = auditColumns(tbl);
    META.set(tbl, {
      cols: cols.map((c) => c.name),
      pk: cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name),
      quiet: AUDIT_TABLES[tbl].quiet || [],
    });
  }
  return META.get(tbl);
}

function keyOf(t, row) {
  return { sql: t.pk.map((k) => `${k} = ?`).join(' AND '), args: t.pk.map((k) => row[k]) };
}

function noteFile(tbl, row) {
  if (!row) return;
  if (tbl === 'documents' && row.file_name) trashFile(row.file_name, 'upload');
  if (tbl === 'people' && row.avatar_file) trashFile(row.avatar_file, 'avatar');
}

// Put one row back how it was before this log entry. Returns true if anything changed.
function revertRow(r, notes, n) {
  const t = meta(r.tbl);
  if (!t) return false;
  const o = parseJSON(r.old, null);
  const w = parseJSON(r.new, null);
  const key = keyOf(t, o || w);
  const cur = db.prepare(`SELECT * FROM ${r.tbl} WHERE ${key.sql}`).get(...key.args);
  if (r.op === 'insert') {
    // Accounts are never removed by undo.
    if (r.tbl === 'users' || !cur) return false;
    noteFile(r.tbl, cur);
    db.prepare(`DELETE FROM ${r.tbl} WHERE ${key.sql}`).run(...key.args);
    return true;
  }
  if (r.op === 'delete') {
    if (r.tbl === 'users' || cur) return false;
    const cols = t.cols.filter((c) => c in o);
    try {
      db.prepare(`INSERT INTO ${r.tbl} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => o[c]));
      db.prepare('DELETE FROM trash_files WHERE name IN (?, ?)').run(o.file_name || '', o.avatar_file || '');
      return true;
    } catch {
      notes.push(`${describeRow({ ...r, op: 'insert' }, n) || 'Something'} couldn't be put back because it clashes with something newer.`);
      return false;
    }
  }
  // An update: put back only what this change touched, and only if nobody changed it again since.
  if (!cur) {
    notes.push(`${describeRow(r, n)}: that was deleted later, so it was left alone.`);
    return false;
  }
  const sets = [];
  let clashed = false;
  for (const c of t.cols) {
    if (t.quiet.includes(c) || !(c in o) || same(o[c], w[c])) continue;
    if (!same(cur[c], w[c])) {
      clashed = true;
      continue;
    }
    sets.push(c);
  }
  if (clashed) notes.push(`${describeRow(r, n)}: some of it was changed again later, so that part was left as it is now.`);
  if (!sets.length) return false;
  if (sets.includes('avatar_file')) noteFile('people', cur);
  db.prepare(`UPDATE ${r.tbl} SET ${sets.map((c) => `${c} = ?`).join(', ')} WHERE ${key.sql}`).run(...sets.map((c) => o[c]), ...key.args);
  return true;
}

// Links left pointing at people or papers that are gone can't stay.
function dropBrokenLinks(notes) {
  const bad = db.pragma('foreign_key_check');
  for (const b of bad) {
    db.prepare(`DELETE FROM ${b.table} WHERE rowid = ?`).run(b.rowid);
  }
  if (bad.length) notes.push(`${bad.length} link${bad.length === 1 ? '' : 's'} to people or papers that are gone now were left out.`);
}

export function undoChange(csId) {
  const c = db.prepare('SELECT * FROM changesets WHERE id = ?').get(csId);
  if (!c) throw httpError(404, 'That change is not in the history.');
  if (!canUndo(c)) throw httpError(400, 'That change was already undone.');
  const ctx = changeContext.getStore();
  const n = makeNamer();
  const rows = db.prepare('SELECT * FROM change_log WHERE changeset = ? ORDER BY id DESC').all(csId);
  const notes = [];
  let changed = 0;
  const title = shapeChangeset(c, n).title;
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const r of rows) if (revertRow(r, notes, n)) changed++;
    dropBrokenLinks(notes);
    if (ctx) {
      db.prepare('UPDATE changesets SET undone_by = ? WHERE id = ?').run(ctx.cs, csId);
      db.prepare('UPDATE changesets SET undoes = ? WHERE id = ?').run(csId, ctx.cs);
    }
  })();
  if (ctx) ctx.summary = `Undid: ${title}`.slice(0, 300);
  return { changed, notes: [...new Set(notes)].slice(0, 20) };
}

// "Go back to how it was before this": one record, every field this change touched.
export function restoreBefore(logId) {
  const r = db.prepare('SELECT * FROM change_log WHERE id = ?').get(logId);
  if (!r || r.op !== 'update' || r.tbl === 'users') throw httpError(400, 'That can\'t be put back this way.');
  const t = meta(r.tbl);
  const o = parseJSON(r.old, {});
  const key = keyOf(t, o);
  const cur = db.prepare(`SELECT * FROM ${r.tbl} WHERE ${key.sql}`).get(...key.args);
  if (!cur) throw httpError(400, 'That was deleted later. Undo the delete instead.');
  const sets = t.cols.filter((c) => !t.quiet.includes(c) && c in o && !same(cur[c], o[c]) && !t.pk.includes(c));
  if (sets.length) {
    if (sets.includes('avatar_file')) noteFile('people', cur);
    db.prepare(`UPDATE ${r.tbl} SET ${sets.map((c) => `${c} = ?`).join(', ')} WHERE ${key.sql}`).run(...sets.map((c) => o[c]), ...key.args);
  }
  const what = describeRow(r, makeNamer());
  setChangeInfo({ summary: `Put back an earlier version: ${String(what || '').replace(/^Changed /, '')}` });
  return { changed: sets.length };
}

/* ---------- Who edited what ---------- */

const BEFORE = 'Before edits were kept';

// Line by line: which version each line of a long text first showed up in.
function blame(versions) {
  let lines = [];
  for (const v of versions) {
    const next = String(v.text || '').split('\n');
    const prev = lines;
    const a = prev.length;
    const b = next.length;
    if (a * b > 4_000_000) {
      lines = next.map((text, i) => (prev[i]?.text === text ? prev[i] : { text, who: v.who, at: v.at }));
      continue;
    }
    // Longest common run of lines, so unchanged lines keep who wrote them.
    const dp = Array.from({ length: a + 1 }, () => new Uint32Array(b + 1));
    for (let i = a - 1; i >= 0; i--) {
      for (let j = b - 1; j >= 0; j--) {
        dp[i][j] = prev[i].text === next[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (j < b) {
      if (i < a && prev[i].text === next[j]) {
        out.push(prev[i]);
        i++;
        j++;
      } else if (i < a && dp[i + 1][j] >= dp[i][j + 1]) i++;
      else {
        out.push({ text: next[j], who: v.who, at: v.at });
        j++;
      }
    }
    lines = out;
  }
  // Runs of lines by the same person read better as one block.
  const blocks = [];
  for (const l of lines) {
    const last = blocks[blocks.length - 1];
    if (last && last.who === l.who && last.at === l.at) last.text += `\n${l.text}`;
    else blocks.push({ ...l });
  }
  return blocks;
}

function fieldAuthors(tbl, rowKey, current, longFields = []) {
  const rows = db.prepare(`SELECT l.*, c.who, c.at FROM change_log l JOIN changesets c ON c.id = l.changeset
    WHERE l.tbl = ? AND l.row_key = ? ORDER BY l.id`).all(tbl, String(rowKey));
  const labels = FIELDS[tbl] || {};
  const fields = {};
  const versions = Object.fromEntries(longFields.map((f) => [f, []]));
  let added = null;
  let prev = null;
  rows.forEach((r, idx) => {
    const o = parseJSON(r.old, null);
    const w = parseJSON(r.new, null);
    if (idx === 0 && r.op !== 'insert' && o) {
      // Whatever was there before the history started.
      for (const f of longFields) if (o[f]) versions[f].push({ text: o[f], who: BEFORE, at: null });
      prev = o;
    }
    if (r.op === 'insert' && !added) added = { who: r.who, at: r.at };
    if (!w) {
      // Deleted: if it comes back later (an undo), compare against how it was.
      prev = o;
      return;
    }
    for (const k of Object.keys(labels)) {
      if (!(k in w)) continue;
      const before = prev ? prev[k] : (r.op === 'insert' ? null : o?.[k]);
      if (same(before, w[k]) || (!prev && r.op === 'insert' && (w[k] === '' || w[k] === null || w[k] === 0 || w[k] === '[]'))) continue;
      fields[k] = { who: r.who, at: r.at };
      if (longFields.includes(k)) versions[k].push({ text: w[k], who: r.who, at: r.at });
    }
    prev = w;
  });
  const lines = {};
  for (const f of longFields) {
    const text = String(current?.[f] || '');
    if (!text) continue;
    const v = versions[f];
    if (!v.length || v[v.length - 1].text !== text) v.push({ text, who: v.length ? 'Someone' : BEFORE, at: null });
    lines[f] = blame(v);
  }
  return { added, fields, lines };
}

export function documentAuthors(docId) {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!d) throw httpError(404, 'That paper is not in the archive any more.');
  const out = fieldAuthors('documents', docId, d, ['transcription', 'description']);
  // Who tagged each person in it.
  const tags = {};
  for (const r of db.prepare(`SELECT l.new, c.who, c.at FROM change_log l JOIN changesets c ON c.id = l.changeset
    WHERE l.tbl = 'document_people' AND l.doc = ? AND l.op = 'insert' ORDER BY l.id`).all(docId)) {
    const w = parseJSON(r.new, {});
    tags[w.person_id] = { who: r.who, at: r.at };
  }
  if (!out.added && d.uploaded_by) {
    const u = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(d.uploaded_by);
    if (u) out.added = { who: u.display_name || u.username, at: d.created_at };
  }
  return { ...out, tags };
}

export function personAuthors(personId) {
  const p = db.prepare('SELECT * FROM people WHERE id = ?').get(personId);
  if (!p) throw httpError(404, 'That person is not on the tree any more.');
  const out = fieldAuthors('people', personId, p, ['bio']);
  // Who linked each relative.
  const links = {};
  for (const r of db.prepare(`SELECT l.tbl, l.new, c.who, c.at FROM change_log l JOIN changesets c ON c.id = l.changeset
    WHERE l.tbl IN ('parent_child', 'partnerships') AND l.op = 'insert' AND (l.p1 = ? OR l.p2 = ?) ORDER BY l.id`).all(personId, personId)) {
    const w = parseJSON(r.new, {});
    const other = r.tbl === 'parent_child' ? (w.parent_id === personId ? w.child_id : w.parent_id) : (w.person1_id === personId ? w.person2_id : w.person1_id);
    links[other] = { who: r.who, at: r.at };
  }
  if (!out.added && p.created_by) {
    const u = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(p.created_by);
    if (u) out.added = { who: u.display_name || u.username, at: p.created_at };
  }
  return { ...out, links };
}
