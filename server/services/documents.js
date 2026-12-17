import path from 'node:path';
import { db, parseJSON, extractYear } from '../db.js';
import { isImage, needsViewCopy, aiCanRead } from './files.js';
import { displayName } from './people.js';

export const DOC_TYPES = {
  photo: 'Photo',
  letter: 'Letter',
  newspaper: 'Newspaper clipping',
  certificate: 'Certificate',
  record: 'Official record',
  military: 'Military record',
  immigration: 'Immigration or travel',
  church: 'Church record',
  book: 'Bible, book or journal',
  card: 'Card or postcard',
  audio: 'Audio or video',
  other: 'Other',
};

export const DOC_FIELDS = ['title', 'description', 'doc_type', 'date_text', 'place', 'is_private', 'transcription', 'needs_names'];

export function cleanDocInput(body = {}) {
  const out = {};
  for (const key of DOC_FIELDS) {
    if (!(key in body)) continue;
    let v = body[key];
    if (key === 'is_private' || key === 'needs_names') v = v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
    else if (key === 'doc_type') v = DOC_TYPES[v] ? v : 'other';
    else v = String(v ?? '').trim().slice(0, key === 'transcription' || key === 'description' ? 200000 : 500);
    out[key] = v;
  }
  if ('date_text' in out) out.year = extractYear(out.date_text);
  return out;
}

export function docPeople(docId, isEditor) {
  const rows = db.prepare(`SELECT p.* FROM document_people dp JOIN people p ON p.id = dp.person_id
    WHERE dp.document_id = ? ORDER BY p.last_name, p.first_name`).all(docId);
  return rows.map((p) => ({ id: p.id, name: displayName(p), living: !!p.living && !isEditor }));
}

export function shapeDoc(d, { isEditor = false, withPeople = false, full = false } = {}) {
  const image = isImage(d.mime_type);
  const out = {
    id: d.id,
    title: d.title || d.original_name || 'Untitled',
    description: d.description,
    doc_type: d.doc_type,
    doc_type_label: DOC_TYPES[d.doc_type] || 'Other',
    date_text: d.date_text,
    year: d.year,
    place: d.place,
    original_name: d.original_name,
    mime_type: d.mime_type,
    size: d.size,
    width: d.width,
    height: d.height,
    is_image: image,
    is_pdf: d.mime_type === 'application/pdf',
    is_private: !!d.is_private,
    ai_status: d.ai_status,
    ai_can_read: aiCanRead(d.mime_type),
    ai_summary: d.ai_summary,
    needs_names: !!d.needs_names,
    has_text: !!(d.transcription || d.ai_summary),
    created_at: d.created_at,
    thumb_url: d.has_thumb ? `/files/${d.id}/thumb` : null,
    view_url: image && (d.has_thumb || !needsViewCopy(d.mime_type)) ? `/files/${d.id}/view` : null,
    file_url: `/files/${d.id}/original`,
  };
  if (full) {
    out.transcription = d.transcription;
    out.ai_facts = parseJSON(d.ai_facts, []);
    out.ai_people = parseJSON(d.ai_people, []);
    out.ai_error = d.ai_error;
    out.ai_updated_at = d.ai_updated_at;
  }
  if (withPeople) out.people = docPeople(d.id, isEditor);
  return out;
}

// Turns what someone typed in the search box into a safe full text query.
export function ftsQuery(q) {
  const words = String(q || '')
    .toLowerCase()
    .match(/[\p{L}\p{N}']+/gu);
  if (!words) return null;
  return words.slice(0, 12).map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
}

export function listDocuments({ q, type, personId, isEditor, limit = 60, offset = 0, sort = 'date', aiStatus, unsorted = false } = {}) {
  const where = [];
  const params = [];
  const fromParams = [];
  let from = 'documents d';
  const match = ftsQuery(q);
  if (match) {
    // Search the words in the paper itself, and the notes family added to it.
    from = 'documents d LEFT JOIN (SELECT rowid AS rid, rank FROM documents_fts WHERE documents_fts MATCH ?) f ON f.rid = d.id';
    fromParams.push(match);
    if (isEditor) {
      // Notes are only searched for signed in family, since only they can see notes.
      where.push("(f.rid IS NOT NULL OR d.id IN (SELECT document_id FROM document_notes WHERE text LIKE ? ESCAPE '\\'))");
      params.push(`%${String(q).trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    } else {
      where.push('f.rid IS NOT NULL');
    }
  }
  if (unsorted) where.push('(d.needs_names = 1 OR NOT EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id = d.id))');
  if (!isEditor) where.push('d.is_private = 0');
  if (type && DOC_TYPES[type]) {
    where.push('d.doc_type = ?');
    params.push(type);
  }
  if (personId === 'none') {
    where.push('NOT EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id = d.id)');
  } else if (personId) {
    where.push('EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id = d.id AND dp.person_id = ?)');
    params.push(Number(personId));
  }
  if (aiStatus) {
    where.push('d.ai_status = ?');
    params.push(aiStatus);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  let order = 'COALESCE(d.year, 99999), d.date_text, d.id';
  if (sort === 'newest') order = 'd.id DESC';
  if (sort === 'title') order = 'd.title COLLATE NOCASE, d.id';
  if (match && sort === 'relevance') order = 'COALESCE(f.rank, 0), d.id';
  if (sort === 'oldest_added') order = 'd.id';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${from} ${whereSql}`).get(...fromParams, ...params).n;
  const rows = db.prepare(`SELECT d.* FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...fromParams, ...params, Math.min(Number(limit) || 60, 500), Number(offset) || 0);
  return { total, items: rows.map((d) => shapeDoc(d, { isEditor, withPeople: true })) };
}

// Notes are family talk ("I think that's cousin Sarah"), so only signed in family see them.
export function docNotes(docId, req) {
  if (!req?.isFamily) return [];
  return db.prepare('SELECT id, user_id, author, text, created_at FROM document_notes WHERE document_id = ? ORDER BY id').all(docId)
    .map((n) => ({
      id: n.id, author: n.author || 'Family', text: n.text, created_at: n.created_at,
      can_delete: !!req && (req.isEditor || (req.user && n.user_id === req.user.id)),
    }));
}

export function getDocument(id) {
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
}

export function linkPerson(docId, personId) {
  db.prepare('INSERT OR IGNORE INTO document_people(document_id, person_id) VALUES (?, ?)').run(docId, personId);
}

export function titleFromFileName(name) {
  const base = path.parse(name || '').name.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Untitled';
}
