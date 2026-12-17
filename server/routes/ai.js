import { Router } from 'express';
import { db } from '../db.js';
import { AI_ENABLED } from '../config.js';
import { requireView, requireEditor, requireFamily } from '../auth.js';
import { httpError } from '../services/people.js';
import { getJob, activeCounts } from '../services/jobs.js';
import { queueDocumentReading, queueResearch, queueChat, VISITORS_CAN_CHAT } from '../services/ai.js';
import { canUseAI } from '../services/permissions.js';
import { modelFor, checkBudget, usageSummary } from '../services/usage.js';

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
  const unread = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE ai_status IN ('none', 'error')").get().n;
  res.json({
    enabled: AI_ENABLED,
    can_use: canUseAI(req),
    visitors_can_chat: VISITORS_CAN_CHAT,
    models: req.isEditor ? { reading: modelFor('reading'), research: modelFor('research') } : undefined,
    active: req.isEditor ? activeCounts() : undefined,
    unread_documents: req.isEditor ? unread : undefined,
    usage: req.isEditor ? usageSummary() : undefined,
  });
});

router.post('/documents/:id/ai', requireFamily, (req, res) => {
  needAI(req);
  checkBudget();
  const id = idParam(req.params.id);
  if (!db.prepare('SELECT 1 FROM documents WHERE id = ?').get(id)) throw httpError(404, 'That document was not found.');
  const jobId = queueDocumentReading(id, { autoLink: req.body?.auto_link !== false, userId: req.user?.id });
  res.json({ job_id: jobId });
});

// Have the AI read every document it has not read yet (or that failed last time).
router.post('/ai/read-all', requireEditor, (req, res) => {
  needAI(req);
  checkBudget();
  const ids = db.prepare("SELECT id FROM documents WHERE ai_status IN ('none', 'error') ORDER BY id").all().map((r) => r.id);
  let queued = 0;
  for (const id of ids) if (queueDocumentReading(id, { autoLink: req.body?.auto_link !== false, userId: req.user?.id })) queued++;
  res.json({ queued });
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
