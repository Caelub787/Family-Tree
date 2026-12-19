import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import yazl from 'yazl';
import { db, getSetting, setSetting, DEFAULT_TITLE } from '../db.js';
import { DATA_DIR, UPLOAD_DIR, AVATAR_DIR, AI_ENABLED } from '../config.js';
import {
  requireView, requireEditor, editingConfigured, sitePasswordOn, publicUser, joinCode, familyOnly, asPersonRow,
} from '../auth.js';
import { displayName } from '../services/people.js';
import { canUseAI, aiForMembers } from '../services/permissions.js';
import { MODEL_CHOICES, modelFor, monthlyBudget } from '../services/usage.js';
import { httpError } from '../services/people.js';
import { exportGedcom } from '../services/gedcom.js';
import { VISITORS_CAN_CHAT } from '../services/ai.js';

const router = Router();

// Who to text when someone forgets a password. Editors fill it in under Settings.
function helpContact() {
  const phone = getSetting('help_phone', '');
  return phone ? { name: getSetting('help_name', ''), phone } : null;
}

const cleanPhone = (v) => String(v || '').replace(/[^\d+().\s-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);

// Public: what the page needs to draw itself, even before signing in.
router.get('/settings', (req, res) => {
  const base = {
    site_title: getSetting('site_title', DEFAULT_TITLE),
    role: req.role,
    user: publicUser(req.user),
    can_view: req.canView,
    is_editor: req.isEditor,
    is_family: req.isFamily,
    editing_configured: editingConfigured(),
    site_password_on: sitePasswordOn(),
    joining_on: !!joinCode(),
    family_only: familyOnly(),
    can_change: !!req.canChange,
    as_person: asPersonRow(req) ? { id: req.asPerson, name: displayName(asPersonRow(req)) } : null,
    help: helpContact(),
    ai_enabled: AI_ENABLED,
    ai_can_use: canUseAI(req),
    visitors_can_chat: VISITORS_CAN_CHAT,
  };
  if (!req.canView) return res.json(base);
  res.json({
    ...base,
    site_intro: getSetting('site_intro', ''),
    root_person_id: Number(getSetting('root_person_id', '0')) || null,
    counts: {
      people: db.prepare('SELECT COUNT(*) AS n FROM people').get().n,
      documents: db.prepare(`SELECT COUNT(*) AS n FROM documents ${req.isFamily ? '' : 'WHERE is_private = 0'}`).get().n,
    },
    ...(req.isEditor ? {
      ai_for_members: aiForMembers(),
      ai_monthly_budget: monthlyBudget(),
      model_reading: modelFor('reading'),
      model_research: modelFor('research'),
      model_choices: MODEL_CHOICES,
    } : {}),
  });
});

router.put('/settings', requireEditor, (req, res) => {
  if ('site_title' in req.body) setSetting('site_title', String(req.body.site_title || '').trim().slice(0, 120) || DEFAULT_TITLE);
  if ('site_intro' in req.body) setSetting('site_intro', String(req.body.site_intro || '').trim().slice(0, 5000));
  if ('root_person_id' in req.body) {
    const id = Number(req.body.root_person_id);
    if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(id)) throw httpError(400, 'That person was not found.');
    setSetting('root_person_id', id);
  }
  if ('family_only' in req.body) setSetting('family_only', req.body.family_only ? '1' : '0');
  if ('help_name' in req.body) setSetting('help_name', String(req.body.help_name || '').trim().slice(0, 60));
  if ('help_phone' in req.body) {
    const phone = cleanPhone(req.body.help_phone);
    if (phone && phone.replace(/\D/g, '').length < 7) throw httpError(400, 'That phone number looks too short.');
    setSetting('help_phone', phone);
  }
  if ('ai_for_members' in req.body) setSetting('ai_for_members', req.body.ai_for_members ? '1' : '0');
  if ('ai_monthly_budget' in req.body) {
    const n = Number(req.body.ai_monthly_budget || 0);
    if (!Number.isFinite(n) || n < 0) throw httpError(400, 'The monthly limit has to be a number of dollars, or 0 for no limit.');
    setSetting('ai_monthly_budget', Math.round(n * 100) / 100);
  }
  for (const kind of ['reading', 'research']) {
    const key = `model_${kind}`;
    if (key in req.body) {
      if (!MODEL_CHOICES.some((m) => m.id === req.body[key])) throw httpError(400, 'Unknown model.');
      setSetting(key, req.body[key]);
    }
  }
  res.json({ ok: true });
});

router.get('/export/family.ged', requireView, (req, res) => {
  res.attachment('family-tree.ged');
  res.type('text/plain; charset=utf-8');
  res.send(exportGedcom({ includeLiving: req.isFamily }));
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
  for (const name of fs.existsSync(AVATAR_DIR) ? fs.readdirSync(AVATAR_DIR) : []) {
    const full = path.join(AVATAR_DIR, name);
    if (fs.statSync(full).isFile()) zip.addFile(full, `uploads/avatars/${name}`, { compress: false });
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
