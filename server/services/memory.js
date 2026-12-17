import crypto from 'node:crypto';
import fs from 'node:fs';
import { db, parseJSON } from '../db.js';
import { uploadPath, AI_READABLE_SQL } from './files.js';

// The AI's reading memory.
//
// Every file the AI reads is saved here under a fingerprint of the file's bytes,
// so the same file is never sent to the AI twice. A paper only gets read again
// when an editor presses "Read again" on purpose. Memory is kept even when a
// document is deleted, so uploading the same file later costs nothing.

export function hashFile(fileName) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(uploadPath(fileName))
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// Makes sure a document has its fingerprint saved, and returns it ('' if the file is missing).
export async function ensureHash(doc) {
  if (doc.file_hash) return doc.file_hash;
  try {
    const hash = await hashFile(doc.file_name);
    db.prepare('UPDATE documents SET file_hash = ? WHERE id = ?').run(hash, doc.id);
    return hash;
  } catch {
    return '';
  }
}

export function recall(hash) {
  if (!hash) return null;
  const row = db.prepare('SELECT * FROM ai_memory WHERE file_hash = ?').get(hash);
  if (!row) return null;
  const result = parseJSON(row.result, null);
  return result ? { ...row, result } : null;
}

export function remember(hash, { documentId = null, model = '', result, cost = 0, readAt = null }) {
  if (!hash || !result) return;
  db.prepare(`INSERT INTO ai_memory (file_hash, document_id, model, result, cost, read_at)
      VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
    ON CONFLICT(file_hash) DO UPDATE SET document_id = excluded.document_id, model = excluded.model,
      result = excluded.result, cost = excluded.cost, read_at = excluded.read_at, times_read = times_read + 1`)
    .run(hash, documentId, String(model || ''), JSON.stringify(result), Number(cost) || 0, readAt);
}

export function noteReuse(hash) {
  db.prepare('UPDATE ai_memory SET times_reused = times_reused + 1, last_reused_at = CURRENT_TIMESTAMP WHERE file_hash = ?').run(hash);
}

export function memoryStats() {
  const row = db.prepare(`SELECT COUNT(*) AS papers, COALESCE(SUM(times_reused), 0) AS reused,
      COALESCE(SUM(times_reused * cost), 0) AS saved FROM ai_memory`).get();
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM documents d
    WHERE d.ai_status IN ('none', 'error') AND ${AI_READABLE_SQL} AND NOT EXISTS (SELECT 1 FROM ai_memory m WHERE m.file_hash = d.file_hash AND d.file_hash != '')`).get().n;
  return { papers: row.papers, reused: row.reused, saved: row.saved, not_read: waiting };
}

// What a document looks like as a saved reading, for papers the AI read
// before the memory existed.
function resultFromDoc(d) {
  return {
    title: d.title,
    doc_type: d.doc_type,
    date_text: d.date_text,
    place: d.place,
    summary: d.ai_summary,
    transcription: d.transcription,
    people: parseJSON(d.ai_people, []),
    facts: parseJSON(d.ai_facts, []),
    // Built from the document page, which may hold the family's own edits.
    seeded: true,
  };
}

// Runs once at start up, in the background: fingerprints any file that does not
// have one yet, then saves anything the AI already read into the memory.
export async function fillMemoryGaps() {
  const missing = db.prepare("SELECT id, file_name, file_hash FROM documents WHERE file_hash = '' ORDER BY id").all();
  for (const d of missing) await ensureHash(d);

  const readBefore = db.prepare(`SELECT d.* FROM documents d
    WHERE d.ai_status = 'done' AND d.file_hash != ''
      AND NOT EXISTS (SELECT 1 FROM ai_memory m WHERE m.file_hash = d.file_hash)
    ORDER BY d.id`).all();
  const seen = new Set();
  for (const d of readBefore) {
    if (seen.has(d.file_hash)) continue;
    seen.add(d.file_hash);
    remember(d.file_hash, { documentId: d.id, result: resultFromDoc(d), readAt: d.ai_updated_at });
  }
  if (missing.length || seen.size) {
    console.log(`Reading memory: fingerprinted ${missing.length} file(s), saved ${seen.size} earlier reading(s).`);
  }
}
