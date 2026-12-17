import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import yazl from 'yazl';
import { db, getSetting, setSetting } from '../db.js';
import { DATA_DIR, UPLOAD_DIR, AI_ENABLED } from '../config.js';
import { requireView, requireEditor, editingConfigured, sitePasswordOn } from '../auth.js';
import { httpError } from '../services/people.js';
import { importGedcom, exportGedcom } from '../services/gedcom.js';
import { VISITORS_CAN_CHAT } from '../services/ai.js';

const router = Router();
const smallUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } });

// Public: what the page needs to draw itself, even before signing in.
router.get('/settings', (req, res) => {
  const base = {
    site_title: getSetting('site_title', 'Our Family Archive'),
    role: req.role,
    can_view: req.canView,
    is_editor: req.isEditor,
    editing_configured: editingConfigured(),
    site_password_on: sitePasswordOn(),
    ai_enabled: AI_ENABLED,
    visitors_can_chat: VISITORS_CAN_CHAT,
  };
  if (!req.canView) return res.json(base);
  res.json({
    ...base,
    site_intro: getSetting('site_intro', ''),
    root_person_id: Number(getSetting('root_person_id', '0')) || null,
    counts: {
      people: db.prepare('SELECT COUNT(*) AS n FROM people').get().n,
      documents: db.prepare(`SELECT COUNT(*) AS n FROM documents ${req.isEditor ? '' : 'WHERE is_private = 0'}`).get().n,
    },
  });
});

router.put('/settings', requireEditor, (req, res) => {
  if ('site_title' in req.body) setSetting('site_title', String(req.body.site_title || '').trim().slice(0, 120) || 'Our Family Archive');
  if ('site_intro' in req.body) setSetting('site_intro', String(req.body.site_intro || '').trim().slice(0, 5000));
  if ('root_person_id' in req.body) {
    const id = Number(req.body.root_person_id);
    if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(id)) throw httpError(400, 'That person was not found.');
    setSetting('root_person_id', id);
  }
  res.json({ ok: true });
});

router.get('/export/family.ged', requireView, (req, res) => {
  res.attachment('family-tree.ged');
  res.type('text/plain; charset=utf-8');
  res.send(exportGedcom({ includeLiving: req.isEditor }));
});

router.post('/import/gedcom', requireEditor, smallUpload.single('file'), (req, res) => {
  if (!req.file) throw httpError(400, 'Please choose a .ged file.');
  const text = req.file.buffer.toString('utf8');
  if (!/^\s*\uFEFF?0\s+HEAD/m.test(text.slice(0, 2000))) throw httpError(400, 'That does not look like a GEDCOM (.ged) file.');
  res.json(importGedcom(text));
});

// One zip with the database and every uploaded file. Keep a copy somewhere safe.
router.get('/export/backup.zip', requireEditor, async (req, res) => {
  const snapshot = path.join(DATA_DIR, `backup-${Date.now()}.db`);
  await db.backup(snapshot);
  const zip = new yazl.ZipFile();
  zip.addFile(snapshot, 'family.db');
  const readme = 'This is a full backup of your family archive.\n\n'
    + 'family.db holds the family tree, document details, transcriptions and AI notes.\n'
    + 'The uploads folder holds every original file you uploaded.\n\n'
    + 'To restore: put family.db and the uploads folder back in the site data folder (DATA_DIR), then restart the site.\n';
  zip.addBuffer(Buffer.from(readme), 'README.txt');
  for (const name of fs.readdirSync(UPLOAD_DIR)) {
    const full = path.join(UPLOAD_DIR, name);
    if (fs.statSync(full).isFile()) zip.addFile(full, `uploads/${name}`, { compress: false });
  }
  zip.end();
  const stamp = new Date().toISOString().slice(0, 10);
  res.attachment(`family-archive-backup-${stamp}.zip`);
  res.type('application/zip');
  zip.outputStream.pipe(res);
  const cleanup = () => fs.rm(snapshot, { force: true }, () => {});
  zip.outputStream.on('end', cleanup);
  res.on('close', cleanup);
});

export default router;
