import { Router } from 'express';
import { db } from '../db.js';
import { AI_ENABLED } from '../config.js';
import { requireView, requireEditor, requireFamily } from '../auth.js';
import { httpError } from '../services/people.js';
import { getJob, activeCounts } from '../services/jobs.js';
import { queueDocumentReading, queueResearch, queueChat, VISITORS_CAN_CHAT } from '../services/ai.js';
import { canUseAI } from '../services/permissions.js';
import { modelFor, usageSummary, BUDGET_MESSAGE } from '../services/usage.js';
import { memoryStats } from '../services/memory.js';
import { AI_READABLE_SQL } from '../services/files.js';

const router = Router();

function idParam(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Bad id.');
  return id;
}

function needAI(req) {
  if (!AI_ENABLED) throw httpError(400, 'The AI is not set up yet. Add an ANTHROPIC_API_KEY in your Render settings.');
  if (!canUseAI(req)) throw httpError(403, 'Only family editors can use the AI right now. An editor can turn it on for everyone in Settings.');
}

router.get('/ai/status', requireView, (req, res) => {
  const memory = req.isEditor ? memoryStats() : null;
  res.json({
    enabled: AI_ENABLED,
    can_use: canUseAI(req),
    visitors_can_chat: VISITORS_CAN_CHAT,
    models: req.isEditor ? { reading: modelFor('reading'), research: modelFor('research') } : undefined,
    active: req.isEditor ? activeCounts() : undefined,
    unread_documents: memory ? memory.not_read : undefined,
    memory: memory || undefined,
    usage: req.isEditor ? usageSummary() : undefined,
  });
});

// Have the AI read one document. It will not read the same file twice:
// if it read it before, the saved reading is used. Only an editor can make it
// read something again on purpose, by sending force: true.
router.post('/documents/:id/ai', requireFamily, (req, res) => {
  needAI(req);
  const id = idParam(req.params.id);
  const doc = db.prepare('SELECT id, is_private, ai_updated_at FROM documents WHERE id = ?').get(id);
  if (!doc || (doc.is_private && !req.isFamily)) throw httpError(404, 'That document was not found.');
  const force = req.body?.force === true;
  if (force && !req.isEditor) throw httpError(403, 'Only a family editor can have the AI read something again.');
  const r = queueDocumentReading(id, { autoLink: req.body?.auto_link !== false, userId: req.user?.id, force });
  if (r.status === 'unsupported') throw httpError(400, 'The AI can read photos, scans, PDF files and text files, but not this kind of file.');
  if (r.status === 'busy') throw httpError(409, 'The AI is already reading this one.');
  if (r.status === 'already_read') throw httpError(409, 'The AI already read this one and saved what it found, so it will not read it again. An editor can ask for a second read.');
  if (r.status === 'over_budget') throw httpError(429, BUDGET_MESSAGE);
  res.json({ status: r.status, job_id: r.job_id || null });
});

// Have the AI read every document it has never read (or that failed last time).
// Anything already in its memory is skipped, so this never pays twice for the same file.
router.post('/ai/read-all', requireEditor, (req, res) => {
  needAI(req);
  const ids = db.prepare(`SELECT d.id FROM documents d WHERE d.ai_status IN ('none', 'error') AND ${AI_READABLE_SQL} ORDER BY d.id`).all().map((r) => r.id);
  let queued = 0;
  let remembered = 0;
  let overBudget = false;
  for (const id of ids) {
    const r = queueDocumentReading(id, { autoLink: req.body?.auto_link !== false, userId: req.user?.id });
    if (r.status === 'queued') queued++;
    if (r.status === 'remembered') remembered++;
    if (r.status === 'over_budget') overBudget = true;
  }
  if (!queued && !remembered && overBudget) throw httpError(429, BUDGET_MESSAGE);
  res.json({ queued, remembered });
});

router.post('/people/:id/research', requireFamily, (req, res) => {
  needAI(req);
  res.json({ job_id: queueResearch(idParam(req.params.id), { userId: req.user?.id }) });
});

router.post('/ai/chat', requireView, (req, res) => {
  if (!AI_ENABLED) throw httpError(400, 'The AI is not set up yet. Add an ANTHROPIC_API_KEY in your Render settings.');
  const family = canUseAI(req);
  if (req.isFamily && !family && !VISITORS_CAN_CHAT) needAI(req);
  res.json({ job_id: queueChat(req.body?.messages, { family, userId: req.user?.id }) });
});

router.get('/jobs/:id', requireView, (req, res) => {
  const job = getJob(String(req.params.id));
  if (!job) throw httpError(404, 'Not found.');
  const mine = req.user && job.user_id === req.user.id;
  const shared = canUseAI(req) && ['research', 'read_document'].includes(job.kind);
  if (!req.isEditor && !mine && !shared && job.kind !== 'chat_visitor') throw httpError(404, 'Not found.');
  delete job.user_id;
  res.json({ job });
});

export default router;
