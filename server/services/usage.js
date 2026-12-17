// Keeps a running estimate of what the AI costs, so the family can set a
// monthly limit. These are estimates; the Claude Console shows the real bill.
import { db, getSetting } from '../db.js';
import { CLAUDE_MODEL } from '../config.js';
import { httpError } from './people.js';

// The models the family can choose between in Settings.
export const MODEL_CHOICES = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best results. The default.' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'About half the cost. Still very good.' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Far cheaper. Fine for clear typed papers, weaker on hard handwriting.' },
];

// Dollars per million tokens: input, output, cache read. Most specific first.
const PRICES = [
  ['claude-opus-5-5', 4, 20, 0.2],
  ['claude-sonnet-5-5', 2, 10, 0.1],
  ['claude-haiku-5-5', 0.1, 0.5, 0.01],
  ['claude-fable-5-2', 8, 40, 0.2],
  ['claude-mythos-5-2', 8, 40, 0.2],
  ['claude-fable-5', 10, 50, 1],
  ['claude-mythos-5', 10, 50, 1],
  ['claude-opus-5', 5, 25, 0.5],
  ['claude-opus-4', 5, 25, 0.5],
  ['claude-sonnet-5', 2, 10, 0.2],
  ['claude-sonnet-4', 3, 15, 0.3],
  ['claude-haiku-4', 1, 5, 0.1],
];
const WEB_SEARCH_COST = 0.01;

// kind is "reading" (documents) or "research" (online searches and the chat).
export function modelFor(kind) {
  const chosen = getSetting(`model_${kind}`, '');
  return MODEL_CHOICES.some((m) => m.id === chosen) ? chosen : CLAUDE_MODEL;
}

export function estimateCost(model, u = {}) {
  const row = PRICES.find(([prefix]) => String(model || '').startsWith(prefix)) || ['', 5, 25, 0.5];
  let [, input, output, cacheRead] = row;
  const input_tokens = u.input_tokens || 0;
  const cache_read = u.cache_read_input_tokens || 0;
  const cache_write = u.cache_creation_input_tokens || 0;
  // Haiku 5.5 charges more when a single request is over 100K tokens.
  if (String(model).startsWith('claude-haiku-5-5') && input_tokens + cache_read + cache_write > 100000) {
    input *= 5;
    output *= 5;
    cacheRead *= 5;
  }
  const tokens = input * input_tokens + output * (u.output_tokens || 0) + cacheRead * cache_read + input * 1.25 * cache_write;
  const searches = u.server_tool_use?.web_search_requests || 0;
  return tokens / 1e6 + searches * WEB_SEARCH_COST;
}

export function recordUsage(message, { jobId = null, kind = '' } = {}) {
  const u = message?.usage;
  if (!u) return 0;
  const cost = estimateCost(message.model, u);
  db.prepare(`INSERT INTO ai_usage (job_id, kind, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, cost)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    jobId, kind, String(message.model || ''), u.input_tokens || 0, u.output_tokens || 0,
    u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0, u.server_tool_use?.web_search_requests || 0, cost,
  );
  return cost;
}

export function monthlyBudget() {
  const n = Number(getSetting('ai_monthly_budget', '0'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function spentThisMonth() {
  return db.prepare("SELECT COALESCE(SUM(cost), 0) AS total FROM ai_usage WHERE created_at >= date('now', 'start of month')").get().total;
}

export function overBudget() {
  const budget = monthlyBudget();
  return budget > 0 && spentThisMonth() >= budget;
}

export const BUDGET_MESSAGE = 'This month\'s AI spending limit has been reached. It resets on the 1st, or an editor can raise it in Settings.';

export function checkBudget() {
  if (overBudget()) throw httpError(429, BUDGET_MESSAGE);
}

export function usageSummary() {
  const byKind = db.prepare(`SELECT kind, COUNT(DISTINCT COALESCE(job_id, id)) AS jobs, SUM(cost) AS cost FROM ai_usage
    WHERE created_at >= date('now', 'start of month') GROUP BY kind`).all();
  return {
    spent_this_month: spentThisMonth(),
    budget: monthlyBudget(),
    by_kind: byKind,
    last_month: db.prepare(`SELECT COALESCE(SUM(cost), 0) AS total FROM ai_usage
      WHERE created_at >= date('now', 'start of month', '-1 month') AND created_at < date('now', 'start of month')`).get().total,
  };
}
