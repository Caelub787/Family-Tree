import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import path from 'node:path';
import { UPLOAD_DIR, MAX_UPLOAD_MB, AVATAR_DIR } from '../config.js';
import { requireView, requireFamily } from '../auth.js';
import { canEditDoc, canEditPerson, canUseAI } from '../services/permissions.js';
import { httpError } from '../services/people.js';
import {
  DOC_TYPES, cleanDocInput, shapeDoc, listDocuments, getDocument, linkPerson, titleFromFileName, docNotes,
} from '../services/documents.js';
import {
  guessMime, newStoredName, processUpload, removeStoredFiles, uploadPath, thumbPath, viewPath, needsViewCopy,
} from '../services/files.js';
import { trashFile, keepChange } from '../services/history.js';
import { queueDocumentReading, recallInto } from '../services/ai.js';
import { hashFile, recall } from '../services/memory.js';
import { BUDGET_MESSAGE } from '../services/usage.js';

const router = Router();

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, newStoredName(file.originalname)),
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 200 },
});

function idParam(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Bad id.');
  return id;
}

function mustGetDoc(id, req) {
  const d = getDocument(id);
  if (!d) throw httpError(404, 'That document was not found.');
  if (d.is_private && !req.isFamily) throw httpError(403, 'This one is only for signed in family. Sign in to see it.');
  return d;
}

function guessType(mime) {
  if (mime.startsWith('audio/') || mime.startsWith('video/')) return 'audio';
  return 'other';
}

router.get('/documents/types', (_req, res) => res.json({ types: DOC_TYPES }));

router.get('/documents', requireView, (req, res) => {
  res.json(listDocuments({
    q: req.query.q,
    type: req.query.type,
    personId: req.query.person,
    sort: req.query.sort,
    aiStatus: req.query.ai_status,
    unsorted: req.query.unsorted === '1' && req.isFamily,
    limit: req.query.limit,
    offset: req.query.offset,
    isEditor: req.isFamily,
  }));
});

router.get('/documents/:id', requireView, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const prev = db.prepare(`SELECT id FROM documents WHERE id < ? ${req.isFamily ? '' : 'AND is_private = 0'} ORDER BY id DESC LIMIT 1`).get(d.id);
  const next = db.prepare(`SELECT id FROM documents WHERE id > ? ${req.isFamily ? '' : 'AND is_private = 0'} ORDER BY id LIMIT 1`).get(d.id);
  res.json({
    document: shapeDoc(d, { isEditor: req.isFamily, withPeople: true, full: true }),
    can_edit: canEditDoc(req, d),
    uploaded_by: req.isFamily && d.uploaded_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(d.uploaded_by)?.display_name || null : null,
    notes: docNotes(d.id, req),
    prev_id: prev?.id || null,
    next_id: next?.id || null,
  });
});

// Upload one or many files. Optional fields: doc_type, people (comma separated ids),
// is_private, date_text, place, description, ai_read ("1" to have the AI read them).
router.post('/documents', requireFamily, keepChange(upload.array('files', 200)), async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, 'No files were received.');
  const peopleIds = String(req.body.people || '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0 && db.prepare('SELECT 1 FROM people WHERE id = ?').get(n));
  const shared = cleanDocInput(req.body);
  const created = [];
  const duplicates = [];
  for (const f of files) {
    // The exact same file is already in the archive: link the people to it instead of adding a copy.
    const hash = await hashFile(f.filename).catch(() => '');
    const existing = hash && db.prepare('SELECT id, title FROM documents WHERE file_hash = ? ORDER BY id LIMIT 1').get(hash);
    if (existing) {
      removeStoredFiles(f.filename);
      for (const pid of peopleIds) linkPerson(existing.id, pid);
      duplicates.push({ id: existing.id, title: existing.title, file: String(f.originalname || '').slice(0, 300) });
      continue;
    }
    const mime = guessMime(f.originalname, f.mimetype);
    const info = await processUpload(f.filename, mime);
    const row = {
      title: files.length === 1 && req.body.title ? String(req.body.title).slice(0, 500) : titleFromFileName(f.originalname),
      description: shared.description || '',
      doc_type: req.body.doc_type && DOC_TYPES[req.body.doc_type] ? req.body.doc_type : guessType(mime),
      date_text: shared.date_text || '',
      year: shared.year ?? null,
      place: shared.place || '',
      is_private: shared.is_private || 0,
      needs_names: shared.needs_names || 0,
      file_name: f.filename,
      original_name: String(f.originalname || '').slice(0, 300),
      mime_type: mime,
      size: f.size,
      width: info.width,
      height: info.height,
      has_thumb: info.hasThumb ? 1 : 0,
      uploaded_by: req.user?.id || null,
      file_hash: hash,
    };
    const cols = Object.keys(row);
    const id = Number(db.prepare(`INSERT INTO documents (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => row[c])).lastInsertRowid);
    for (const pid of peopleIds) linkPerson(id, pid);
    created.push(id);
  }
  let queued = 0;
  let remembered = 0;
  let skipped = null;
  const autoLink = ['1', 'true', 'on'].includes(String(req.body.ai_autolink ?? '1'));
  const wantsAI = canUseAI(req) && ['1', 'true', 'on'].includes(String(req.body.ai_read));
  for (const id of created) {
    const doc = getDocument(id);
    // A file the AI read before (maybe deleted and uploaded again) gets its saved reading for free.
    if (recall(doc.file_hash)) {
      if (recallInto(doc, { autoLink })) remembered++;
    } else if (wantsAI) {
      const r = queueDocumentReading(id, { autoLink, userId: req.user?.id });
      if (r.status === 'queued') queued++;
      if (r.status === 'over_budget') skipped = BUDGET_MESSAGE;
    }
  }
  res.status(201).json({ ids: created, duplicates, ai_queued: queued, ai_remembered: remembered, ai_skipped: skipped });
});

function mustEditDoc(req, d) {
  if (!canEditDoc(req, d)) throw httpError(403, 'Only an editor or whoever uploaded this can change it.');
}

router.put('/documents/:id', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  mustEditDoc(req, mustGetDoc(id, req));
  const data = cleanDocInput(req.body);
  const cols = Object.keys(data);
  if (cols.length) {
    db.prepare(`UPDATE documents SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(...cols.map((c) => data[c]), id);
  }
  res.json({ ok: true });
});

router.delete('/documents/:id', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const d = mustGetDoc(id, req);
  mustEditDoc(req, d);
  db.transaction(() => {
    db.prepare('UPDATE people SET photo_doc_id = NULL WHERE photo_doc_id = ?').run(id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  })();
  // The file is kept for a while, so undoing the delete can bring it back.
  trashFile(d.file_name, 'upload');
  res.json({ ok: true });
});

// Family notes on a paper or photo, like "I think this is Aunt Rose on the left".
router.post('/documents/:id/notes', requireFamily, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const text = String(req.body?.text || '').trim().slice(0, 5000);
  if (!text) throw httpError(400, 'Please write a note first.');
  const author = req.user?.display_name || 'A family editor';
  db.prepare('INSERT INTO document_notes (document_id, user_id, author, text) VALUES (?, ?, ?, ?)').run(d.id, req.user?.id || null, author, text);
  res.status(201).json({ notes: docNotes(d.id, req) });
});

router.delete('/documents/:id/notes/:noteId', requireFamily, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const note = db.prepare('SELECT * FROM document_notes WHERE id = ? AND document_id = ?').get(idParam(req.params.noteId), d.id);
  if (!note) throw httpError(404, 'That note was not found.');
  if (!req.isEditor && !(req.user && note.user_id === req.user.id)) throw httpError(403, 'Only an editor or whoever wrote a note can delete it.');
  db.prepare('DELETE FROM document_notes WHERE id = ?').run(note.id);
  res.json({ notes: docNotes(d.id, req) });
});

// Any family member can say "we still don't know who is in this" or "everyone is named now".
router.put('/documents/:id/needs-names', requireFamily, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  db.prepare('UPDATE documents SET needs_names = ? WHERE id = ?').run(req.body?.value ? 1 : 0, d.id);
  res.json({ ok: true });
});

// Any family member can say who is in a photo or paper.
router.post('/documents/:id/people', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  mustGetDoc(id, req);
  const ids = Array.isArray(req.body.person_ids) ? req.body.person_ids : [req.body.person_id];
  for (const raw of ids) {
    const pid = idParam(raw);
    if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(pid)) throw httpError(404, 'That person was not found.');
    linkPerson(id, pid);
  }
  res.json({ ok: true });
});

router.delete('/documents/:id/people/:personId', requireFamily, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const personId = idParam(req.params.personId);
  const person = db.prepare('SELECT * FROM people WHERE id = ?').get(personId);
  if (!canEditDoc(req, d) && !canEditPerson(req, person)) {
    throw httpError(403, 'Only an editor or whoever uploaded this can remove people from it.');
  }
  db.prepare('DELETE FROM document_people WHERE document_id = ? AND person_id = ?').run(d.id, personId);
  res.json({ ok: true });
});

// Files themselves. variant is original, view (browser friendly image) or thumb.
export const filesRouter = Router();

// Profile photos. The name changes every time a photo is replaced, so they can be cached for good.
filesRouter.get('/files/avatar/:name', requireView, (req, res) => {
  const name = String(req.params.name);
  const owner = /^p\d+-[a-f0-9]{12}\.webp$/.test(name) && db.prepare('SELECT living FROM people WHERE avatar_file = ?').get(name);
  // Living people's photos are for signed in family only.
  if (!owner || (owner.living && !req.isFamily)) throw httpError(404, 'Not found.');
  res.setHeader('Cache-Control', `${owner.living || req.role ? 'private' : 'public'}, max-age=31536000, immutable`);
  res.type('image/webp');
  res.sendFile(path.join(AVATAR_DIR, name));
});
filesRouter.get('/files/:id/:variant', requireView, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const variant = req.params.variant;
  let file = uploadPath(d.file_name);
  let type = d.mime_type;
  if (variant === 'thumb') {
    file = thumbPath(d.file_name);
    type = 'image/webp';
  } else if (variant === 'view' && needsViewCopy(d.mime_type)) {
    file = viewPath(d.file_name);
    type = 'image/jpeg';
  } else if (!['original', 'view'].includes(variant)) {
    throw httpError(404, 'Not found.');
  }
  if (!fs.existsSync(file)) throw httpError(404, 'That file is missing.');
  res.setHeader('Cache-Control', d.is_private || req.role ? 'private, max-age=3600' : 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SVG and HTML-ish files could run scripts, so those always download instead of opening.
  const risky = /svg|html|xml|javascript/i.test(type);
  if (variant === 'original' && (req.query.download === '1' || risky)) res.attachment(d.original_name || 'file');
  res.type(risky ? 'application/octet-stream' : type);
  res.sendFile(file);
});

export default router;
