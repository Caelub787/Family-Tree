import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import { UPLOAD_DIR, MAX_UPLOAD_MB, AI_ENABLED } from '../config.js';
import { requireView, requireEditor } from '../auth.js';
import { httpError } from '../services/people.js';
import {
  DOC_TYPES, cleanDocInput, shapeDoc, listDocuments, getDocument, linkPerson, titleFromFileName,
} from '../services/documents.js';
import {
  guessMime, newStoredName, processUpload, removeStoredFiles, uploadPath, thumbPath, viewPath, needsViewCopy,
} from '../services/files.js';
import { queueDocumentReading } from '../services/ai.js';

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
  if (!d || (d.is_private && !req.isEditor)) throw httpError(404, 'That document was not found.');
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
    isEditor: req.isEditor,
  }));
});

router.get('/documents/:id', requireView, (req, res) => {
  const d = mustGetDoc(idParam(req.params.id), req);
  const prev = db.prepare(`SELECT id FROM documents WHERE id < ? ${req.isEditor ? '' : 'AND is_private = 0'} ORDER BY id DESC LIMIT 1`).get(d.id);
  const next = db.prepare(`SELECT id FROM documents WHERE id > ? ${req.isEditor ? '' : 'AND is_private = 0'} ORDER BY id LIMIT 1`).get(d.id);
  res.json({
    document: shapeDoc(d, { isEditor: req.isEditor, withPeople: true, full: true }),
    prev_id: prev?.id || null,
    next_id: next?.id || null,
  });
});

// Upload one or many files. Optional fields: doc_type, people (comma separated ids),
// is_private, date_text, place, description, ai_read ("1" to have the AI read them).
router.post('/documents', requireEditor, upload.array('files', 200), async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, 'No files were received.');
  const peopleIds = String(req.body.people || '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0 && db.prepare('SELECT 1 FROM people WHERE id = ?').get(n));
  const shared = cleanDocInput(req.body);
  const created = [];
  for (const f of files) {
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
    };
    const cols = Object.keys(row);
    const id = Number(db.prepare(`INSERT INTO documents (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => row[c])).lastInsertRowid);
    for (const pid of peopleIds) linkPerson(id, pid);
    created.push(id);
  }
  let queued = 0;
  if (AI_ENABLED && ['1', 'true', 'on'].includes(String(req.body.ai_read))) {
    const autoLink = ['1', 'true', 'on'].includes(String(req.body.ai_autolink ?? '1'));
    for (const id of created) if (queueDocumentReading(id, { autoLink })) queued++;
  }
  res.status(201).json({ ids: created, ai_queued: queued });
});

router.put('/documents/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  mustGetDoc(id, req);
  const data = cleanDocInput(req.body);
  const cols = Object.keys(data);
  if (cols.length) {
    db.prepare(`UPDATE documents SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(...cols.map((c) => data[c]), id);
  }
  res.json({ ok: true });
});

router.delete('/documents/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const d = mustGetDoc(id, req);
  db.transaction(() => {
    db.prepare('UPDATE people SET photo_doc_id = NULL WHERE photo_doc_id = ?').run(id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  })();
  removeStoredFiles(d.file_name);
  res.json({ ok: true });
});

router.post('/documents/:id/people', requireEditor, (req, res) => {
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

router.delete('/documents/:id/people/:personId', requireEditor, (req, res) => {
  db.prepare('DELETE FROM document_people WHERE document_id = ? AND person_id = ?')
    .run(idParam(req.params.id), idParam(req.params.personId));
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
