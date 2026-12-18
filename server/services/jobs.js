import crypto from 'node:crypto';
import { db, parseJSON } from '../db.js';
import { runAsChange } from './history.js';

// AI work runs in the background so a slow answer never times out the web page.
// "background" is for document reading and research, "interactive" for chat,
// so a long batch of documents never holds up a question someone just asked.
const lanes = {
  background: { running: 0, max: 2, items: [] },
  interactive: { running: 0, max: 3, items: [] },
};

// Clean out old chat jobs (they hold copies of conversations).
db.prepare(`DELETE FROM jobs WHERE kind = 'chat' AND created_at < datetime('now', '-7 days')`).run();
db.prepare(`DELETE FROM jobs WHERE created_at < datetime('now', '-90 days')`).run();

export function createJob({ kind, targetId = null, input = {}, lane = 'background', run, userId = null }) {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO jobs (id, kind, target_id, input, user_id) VALUES (?, ?, ?, ?, ?)')
    .run(id, kind, targetId, JSON.stringify(input), userId);
  lanes[lane].items.push({ id, run });
  pump(lane);
  return id;
}

function pump(laneName) {
  const lane = lanes[laneName];
  while (lane.running < lane.max && lane.items.length) {
    const item = lane.items.shift();
    lane.running++;
    runAsChange({ who: 'AI helper', action: 'AI' }, () => execute(item)).finally(() => {
      lane.running--;
      pump(laneName);
    });
  }
}

async function execute({ id, run }) {
  update(id, { status: 'running' });
  const ctx = {
    id,
    progress(text) {
      const row = db.prepare('SELECT progress FROM jobs WHERE id = ?').get(id);
      const list = parseJSON(row?.progress, []);
      list.push({ at: new Date().toISOString(), text: String(text).slice(0, 500) });
      update(id, { progress: JSON.stringify(list.slice(-60)) });
    },
  };
  try {
    const result = await run(ctx);
    update(id, { status: 'done', result: JSON.stringify(result ?? null) });
  } catch (err) {
    console.error(`Job ${id} failed:`, err);
    update(id, { status: 'error', error: friendlyError(err) });
  }
}

function update(id, fields) {
  const cols = Object.keys(fields);
  db.prepare(`UPDATE jobs SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(...cols.map((c) => fields[c]), id);
}

export function friendlyError(err) {
  const name = err?.constructor?.name || '';
  const status = err?.status;
  if (name === 'AuthenticationError' || status === 401) {
    return 'The AI key on the server was not accepted. Check ANTHROPIC_API_KEY in your Render settings.';
  }
  if (name === 'PermissionDeniedError' || status === 403) {
    return 'Your Anthropic account is not allowed to use this feature. If this was a web search, turn on web search in the Claude Console (Settings, Privacy).';
  }
  if (name === 'RateLimitError' || status === 429) {
    return 'The AI is getting too many requests right now. Please wait a minute and try again.';
  }
  if (status === 529 || name === 'InternalServerError') {
    return 'The AI service is busy or having trouble right now. Please try again in a few minutes.';
  }
  if (name === 'APIConnectionError' || name === 'APIConnectionTimeoutError') {
    return 'Could not reach the AI service. Please try again in a few minutes.';
  }
  if (name === 'BadRequestError' || status === 400) {
    const msg = err?.error?.error?.message || err?.message || '';
    if (/credit balance/i.test(msg)) return 'Your Anthropic account is out of credit. Add credit in the Claude Console, then try again.';
    return `The AI could not handle this request: ${msg}`;
  }
  return err?.message || 'Something went wrong.';
}

export function getJob(id) {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    target_id: row.target_id,
    user_id: row.user_id,
    status: row.status,
    progress: parseJSON(row.progress, []),
    result: row.result ? parseJSON(row.result, null) : null,
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function activeCounts() {
  const rows = db.prepare(`SELECT kind, status, COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running') GROUP BY kind, status`).all();
  const out = {};
  for (const r of rows) {
    out[r.kind] ??= { queued: 0, running: 0 };
    out[r.kind][r.status] = r.n;
  }
  return out;
}

export function jobsToday(kind) {
  return db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE kind = ? AND created_at >= datetime('now', '-1 day')`).get(kind).n;
}
