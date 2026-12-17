import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import { UPLOAD_DIR, MAX_UPLOAD_MB } from '../config.js';
import { requireView, requireFamily } from '../auth.js';
import { canEditDoc, canEditPerson, canUseAI } from '../services/permissions.js';
import { httpError } from '../services/people.js';
import {
  DOC_TYPES, cleanDocInput, shapeDoc, listDocuments, getDocument, linkPerson, titleFromFileName,
} from '../services/documents.js';
import {
  guessMime, newStoredName, processUpload, removeStoredFiles, uploadPath, thumbPath, viewPath, needsViewCopy,
} from '../services/files.js';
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
  if (!d || (d.is_private && !req.isFamily)) throw httpError(404, 'That document was not found.');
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
    prev_id: prev?.id || null,
    next_id: next?.id || null,
  });
});

// Upload one or many files. Optional fields: doc_type, people (comma separated ids),
// is_private, date_text, place, description, ai_read ("1" to have the AI read them).
router.post('/documents', requireFamily, upload.array('files', 200), async (req, res) => {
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
  removeStoredFiles(d.file_name);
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
  res.setHeader('Cache-Control', d.is_private ? 'private, max-age=3600' : 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SVG and HTML-ish files could run scripts, so those always download instead of opening.
  const risky = /svg|html|xml|javascript/i.test(type);
  if (variant === 'original' && (req.query.download === '1' || risky)) res.attachment(d.original_name || 'file');
  res.type(risky ? 'application/octet-stream' : type);
  res.sendFile(file);
});

export default router;
