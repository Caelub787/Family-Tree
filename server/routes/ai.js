import { Router } from 'express';
import { db } from '../db.js';
import { AI_ENABLED, CLAUDE_MODEL } from '../config.js';
import { requireView, requireEditor } from '../auth.js';
import { httpError } from '../services/people.js';
import { getJob, activeCounts } from '../services/jobs.js';
import { queueDocumentReading, queueResearch, queueChat, VISITORS_CAN_CHAT } from '../services/ai.js';

const router = Router();

function idParam(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Bad id.');
  return id;
}

function needAI() {
  if (!AI_ENABLED) throw httpError(400, 'The AI is not set up yet. Add an ANTHROPIC_API_KEY in your Render settings.');
}

router.get('/ai/status', requireView, (req, res) => {
  const unread = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE ai_status IN ('none', 'error')").get().n;
  res.json({
    enabled: AI_ENABLED,
    model: req.isEditor ? CLAUDE_MODEL : undefined,
    visitors_can_chat: VISITORS_CAN_CHAT,
    active: req.isEditor ? activeCounts() : undefined,
    unread_documents: req.isEditor ? unread : undefined,
  });
});

router.post('/documents/:id/ai', requireEditor, (req, res) => {
  needAI();
  const id = idParam(req.params.id);
  if (!db.prepare('SELECT 1 FROM documents WHERE id = ?').get(id)) throw httpError(404, 'That document was not found.');
  const jobId = queueDocumentReading(id, { autoLink: req.body?.auto_link !== false });
  res.json({ job_id: jobId });
});

// Have the AI read every document it has not read yet (or that failed last time).
router.post('/ai/read-all', requireEditor, (req, res) => {
  needAI();
  const ids = db.prepare("SELECT id FROM documents WHERE ai_status IN ('none', 'error') ORDER BY id").all().map((r) => r.id);
  let queued = 0;
  for (const id of ids) if (queueDocumentReading(id, { autoLink: req.body?.auto_link !== false })) queued++;
  res.json({ queued });
});

router.post('/people/:id/research', requireEditor, (req, res) => {
  needAI();
  res.json({ job_id: queueResearch(idParam(req.params.id)) });
});

router.post('/ai/chat', requireView, (req, res) => {
  needAI();
  res.json({ job_id: queueChat(req.body?.messages, { isEditor: req.isEditor }) });
});

router.get('/jobs/:id', requireView, (req, res) => {
  const job = getJob(String(req.params.id));
  if (!job) throw httpError(404, 'Not found.');
  if (!req.isEditor && job.kind !== 'chat_visitor') throw httpError(404, 'Not found.');
  res.json({ job });
});

export default router;
