import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { db, parseJSON, extractYear } from '../db.js';
import { AI_ENABLED } from '../config.js';
import { modelFor, recordUsage, checkBudget, overBudget, BUDGET_MESSAGE } from './usage.js';
import { createJob, jobsToday } from './jobs.js';
import { ensureHash, recall, remember, noteReuse } from './memory.js';
import { imageForAI, isImage, uploadPath, aiCanRead } from './files.js';
import {
  DOC_TYPES, getDocument, linkPerson, titleFromFileName, ftsQuery, docPeople,
} from './documents.js';
import {
  getPerson, parentsOf, childrenOf, partnersOf, siblingsOf, displayName, fullName, shapePerson, httpError,
} from './people.js';

let client = null;
function getClient() {
  if (!AI_ENABLED) throw httpError(400, 'The AI is not set up yet. Add an ANTHROPIC_API_KEY in your Render settings.');
  client ??= new Anthropic({ maxRetries: 3 });
  return client;
}

// Newer models can hand a request to a backup model if their safety filter
// declines it by mistake. This turns that on where the model supports it.
function fallbackParams(model) {
  if (/^claude-(opus-5|fable-5|mythos-5|sonnet-5-5)/.test(model)) {
    return { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  }
  return {};
}

// kind is "reading" or "research", each with its own model choice in Settings.
function requestBase(effort, kind) {
  const model = modelFor(kind);
  return { model, output_config: { effort }, ...fallbackParams(model) };
}

function textOf(message) {
  return message.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

function checkStop(message) {
  if (message.stop_reason === 'refusal') {
    throw new Error('The AI declined to work on this one. Try rewording, or do this one by hand.');
  }
}

const WEB_SEARCH = { type: 'web_search_20260318', name: 'web_search' };
const WEB_FETCH = { type: 'web_fetch_20260318', name: 'web_fetch' };

/* ------------------------------------------------------------------ */
/* Shared descriptions of the family                                    */
/* ------------------------------------------------------------------ */

function personLine(p, seesPrivate) {
  const s = shapePerson(p, seesPrivate);
  if (s.details_hidden) return `#${p.id} ${s.display_name} (living, details private)`;
  const bits = [`#${p.id} ${fullName(p)}`];
  if (p.nickname) bits.push(`called "${p.nickname}"`);
  const others = s.other_names || [];
  if (others.length) bits.push(`also known as ${others.map((n) => `${n.name}${n.type !== 'other' ? ` (${n.type} name)` : ''}`).join(', ')}`);
  if (p.sex !== 'U') bits.push(p.sex === 'M' ? 'male' : 'female');
  if (p.birth_date || p.birth_place) bits.push(`born ${[p.birth_date, p.birth_place].filter(Boolean).join(', ')}`);
  if (p.death_date || p.death_place) bits.push(`died ${[p.death_date, p.death_place].filter(Boolean).join(', ')}`);
  if (p.living) bits.push('living');
  if (p.occupation) bits.push(`occupation: ${p.occupation}`);
  const homes = s.residences || [];
  if (homes.length) {
    const when = (r) => (r.from && r.to ? ` (${r.from} to ${r.to})` : r.from ? ` (from ${r.from})` : r.to ? ` (until ${r.to})` : '');
    const where = (r) => [r.address, r.place].filter(Boolean).join(', ') || 'somewhere';
    bits.push(`lived ${homes.map((r) => `at ${where(r)}${when(r)}${r.note ? ` [${r.note}]` : ''}`).join(', ')}`);
  }
  return bits.join('; ');
}

function familyIndex(seesPrivate) {
  const people = db.prepare('SELECT * FROM people ORDER BY id').all();
  const parents = new Map();
  for (const r of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) {
    if (!parents.has(r.child_id)) parents.set(r.child_id, []);
    parents.get(r.child_id).push(`#${r.parent_id}`);
  }
  const spouses = new Map();
  for (const r of db.prepare('SELECT person1_id, person2_id FROM partnerships').all()) {
    for (const [a, b] of [[r.person1_id, r.person2_id], [r.person2_id, r.person1_id]]) {
      if (!spouses.has(a)) spouses.set(a, []);
      spouses.get(a).push(`#${b}`);
    }
  }
  return people.map((p) => {
    let line = personLine(p, seesPrivate);
    if (parents.has(p.id)) line += `; parents ${parents.get(p.id).join(' and ')}`;
    if (spouses.has(p.id)) line += `; spouse/partner ${spouses.get(p.id).join(', ')}`;
    return line;
  }).join('\n');
}

function documentIndex(seesPrivate, limit = 1500) {
  const rows = db.prepare(`SELECT id, title, doc_type, date_text, place, ai_summary, description FROM documents
    ${seesPrivate ? '' : 'WHERE is_private = 0'} ORDER BY COALESCE(year, 99999), id LIMIT ?`).all(limit);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM documents ${seesPrivate ? '' : 'WHERE is_private = 0'}`).get().n;
  const links = new Map();
  for (const r of db.prepare('SELECT document_id, person_id FROM document_people').all()) {
    if (!links.has(r.document_id)) links.set(r.document_id, []);
    links.get(r.document_id).push(`#${r.person_id}`);
  }
  const lines = rows.map((d) => {
    const about = (d.ai_summary || d.description || '').replace(/\s+/g, ' ').slice(0, 220);
    return `doc ${d.id}: "${d.title}" (${DOC_TYPES[d.doc_type] || 'Other'}${d.date_text ? `, ${d.date_text}` : ''}${d.place ? `, ${d.place}` : ''})`
      + `${links.has(d.id) ? ` people ${links.get(d.id).join(' ')}` : ''}${about ? `. ${about}` : ''}`;
  });
  if (total > rows.length) lines.push(`(${total - rows.length} more documents are not listed here. Use search_archive to find them.)`);
  return lines.join('\n') || '(no documents uploaded yet)';
}

/* ------------------------------------------------------------------ */
/* 1. Reading a document                                                */
/* ------------------------------------------------------------------ */

const READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'doc_type', 'date_text', 'place', 'summary', 'transcription', 'people', 'facts'],
  properties: {
    title: { type: 'string', description: 'A short, plain title a family member would recognize, under 80 characters.' },
    doc_type: { type: 'string', enum: Object.keys(DOC_TYPES) },
    date_text: { type: 'string', description: 'Date of the document or photo as best known, like "12 March 1923", "about 1950", or "" if unknown.' },
    place: { type: 'string', description: 'Where it was written, taken or published, or "" if unknown.' },
    summary: { type: 'string', description: 'Two to five plain sentences about what this is and why it matters to the family.' },
    transcription: { type: 'string', description: 'Every readable word, keeping line breaks. Mark unreadable words as [illegible]. For photos with no writing, describe the photo instead.' },
    people: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'role', 'person_id', 'confidence', 'reason'],
        properties: {
          name: { type: 'string', description: 'The name as it appears in the document.' },
          role: { type: 'string', description: 'For example: pictured, writer, recipient, mentioned, the deceased, the bride.' },
          person_id: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'The matching # id from the family list, or null if no one matches.' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          reason: { type: 'string', description: 'Why this match makes sense, in one short sentence.' },
        },
      },
    },
    facts: {
      type: 'array',
      items: { type: 'string' },
      description: 'Specific genealogy facts this document shows, each as one sentence. For example: "John Kowalski married Anna Nowak on 4 June 1921 in Scranton, Pennsylvania."',
    },
  },
};

function readingSystemPrompt() {
  return `You help a family turn their old papers and photos into a digital family archive. You will be shown one item at a time: a scanned letter, newspaper clipping, certificate, photo, or similar.

Read it carefully, including handwriting, faded print and writing on the back of photos. Transcribe exactly what is written, keeping the original spelling. Then work out who in the family it involves.

Match people only to the family list below, using the # id. Use "high" confidence only when the name and other details (dates, places, relatives) clearly fit. If a name is common or details conflict, use "medium" or "low", or null when no one fits. People who are not in the list can still be included with person_id null.

Write summaries and titles in plain, warm, everyday English. Do not guess dates or places that the item does not support.

The family tree so far:
${familyIndex(true) || '(no one has been added yet)'}`;
}

// Asks the AI to read a document, unless it has read this exact file before.
// Returns { status, job_id } where status is one of:
//   queued       the AI will read it (job_id says which job)
//   remembered   the same file was read before, so the saved reading was used for free
//   already_read the AI already read this document (pass force to read it again)
//   busy         it is being read right now
//   over_budget  this month's spending limit is used up
//   unsupported  the AI cannot read this kind of file (audio, video, Word...)
//   missing      no such document
export function queueDocumentReading(docId, { autoLink = true, userId = null, force = false } = {}) {
  const doc = getDocument(docId);
  if (!doc) return { status: 'missing' };
  if (!aiCanRead(doc.mime_type)) return { status: 'unsupported' };
  if (['queued', 'running'].includes(doc.ai_status)) return { status: 'busy' };
  if (!force) {
    if (doc.ai_status === 'done') return { status: 'already_read' };
    if (recallInto(doc, { autoLink })) return { status: 'remembered' };
  }
  if (overBudget()) return { status: 'over_budget' };
  db.prepare("UPDATE documents SET ai_status = 'queued', ai_error = '' WHERE id = ?").run(docId);
  const jobId = createJob({
    kind: 'read_document',
    targetId: docId,
    input: { autoLink, force },
    userId,
    run: (ctx) => readDocument(docId, ctx, { autoLink, force }).catch((err) => {
      // If it had a good reading before (a second read was asked for), keep that one.
      db.prepare(`UPDATE documents SET ai_status = CASE WHEN ai_updated_at IS NULL THEN 'error' ELSE 'done' END,
        ai_error = ? WHERE id = ?`).run(String(err.message || err).slice(0, 500), docId);
      throw err;
    }),
  });
  return { status: 'queued', job_id: jobId };
}

// Uses a saved reading of the same file, if there is one. No AI call, no cost.
export function recallInto(doc, { autoLink = true } = {}) {
  const memory = recall(doc.file_hash);
  if (!memory) return false;
  applyReading(doc.id, memory.result, { autoLink, readAt: memory.read_at });
  noteReuse(doc.file_hash);
  return true;
}

async function documentContent(doc) {
  if (isImage(doc.mime_type)) {
    const img = await imageForAI(doc.file_name);
    return { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } };
  }
  if (doc.mime_type === 'application/pdf') {
    if (doc.size > 30 * 1024 * 1024) throw new Error('This PDF is too large for the AI to read (the limit is about 30 MB). Try splitting it into smaller files.');
    const data = fs.readFileSync(uploadPath(doc.file_name)).toString('base64');
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
  }
  if (doc.mime_type === 'text/plain') {
    const data = fs.readFileSync(uploadPath(doc.file_name), 'utf8').slice(0, 400000);
    return { type: 'document', source: { type: 'text', media_type: 'text/plain', data } };
  }
  throw new Error('The AI can read photos, scans, PDF files and text files, but not this kind of file.');
}

// One read at a time per file, so two copies of the same file queued together
// never both go to the AI: the second waits, then uses the saved reading.
const fileLocks = new Map();
async function lockFile(hash) {
  const before = fileLocks.get(hash) || Promise.resolve();
  let release;
  const mine = new Promise((resolve) => { release = resolve; });
  const chain = before.then(() => mine);
  fileLocks.set(hash, chain);
  await before;
  return () => {
    release();
    if (fileLocks.get(hash) === chain) fileLocks.delete(hash);
  };
}

async function readDocument(docId, ctx, opts) {
  const doc = getDocument(docId);
  if (!doc) throw new Error('This document was deleted.');
  const hash = await ensureHash(doc);
  const unlock = hash ? await lockFile(hash) : () => {};
  try {
    return await readDocumentNow(docId, hash, ctx, opts);
  } finally {
    unlock();
  }
}

async function readDocumentNow(docId, hash, ctx, { autoLink, force = false }) {
  const doc = getDocument(docId);
  if (!doc) throw new Error('This document was deleted.');
  if (!force && recallInto(doc, { autoLink })) {
    ctx.progress(`"${doc.title}" was read before, so the saved reading was used`);
    return { document_id: docId, remembered: true };
  }
  if (overBudget()) throw new Error(BUDGET_MESSAGE);
  db.prepare("UPDATE documents SET ai_status = 'running' WHERE id = ?").run(docId);
  ctx.progress(`Reading "${doc.title}"`);

  const known = [];
  if (doc.title && doc.title !== titleFromFileName(doc.original_name)) known.push(`Title given by the family: ${doc.title}`);
  if (doc.description) known.push(`Notes from the family: ${doc.description}`);
  const famNotes = db.prepare('SELECT text FROM document_notes WHERE document_id = ? ORDER BY id').all(docId).map((n) => n.text);
  if (famNotes.length) known.push(`More notes from the family:\n${famNotes.map((t) => `- ${t}`).join('\n')}`);
  if (doc.date_text) known.push(`Date noted by the family: ${doc.date_text}`);
  const tagged = docPeople(docId, true);
  if (tagged.length) known.push(`The family already linked these people to it: ${tagged.map((p) => `#${p.id} ${p.name}`).join(', ')}`);

  const content = [
    await documentContent(doc),
    {
      type: 'text',
      text: `${known.length ? `${known.join('\n')}\n\n` : ''}Please read this item (file name: ${doc.original_name || 'unknown'}) and fill in every field.`,
    },
  ];

  const stream = getClient().beta.messages.stream({
    ...requestBase('medium', 'reading'),
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: READ_SCHEMA } },
    max_tokens: 32000,
    system: [{ type: 'text', text: readingSystemPrompt(), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content }],
  });
  const message = await stream.finalMessage();
  const cost = recordUsage(message, { jobId: ctx.id, kind: 'read_document' });
  checkStop(message);
  if (message.stop_reason === 'max_tokens') throw new Error('This document has more text than the AI could write out in one go.');
  const out = parseJSON(textOf(message), null);
  if (!out) throw new Error('The AI answer could not be understood. Please try again.');

  // What the AI said last time, so a second read can swap out its own old words.
  const before = force ? recall(hash)?.result : null;
  // Save it to memory first, so this file never has to be read again.
  remember(hash, { documentId: docId, model: message.model, result: out, cost });
  if (!getDocument(docId)) throw new Error('This document was deleted.');
  const { linked, title } = applyReading(docId, out, { autoLink, previous: before && !before.seeded ? before : null });
  ctx.progress(`Finished reading "${title}"`);
  return { document_id: docId, linked };
}

// Puts a reading (fresh from the AI, or from memory) onto a document.
// Anything the family typed in themselves is kept. On a second read, "previous"
// is the AI's last reading, and fields that still hold its old words get the new ones.
function applyReading(docId, out, { autoLink = true, readAt = null, previous = null } = {}) {
  const now = getDocument(docId);
  const people = (Array.isArray(out.people) ? out.people : []).map((p) => (
    Number.isInteger(p?.person_id) && !getPerson(p.person_id) ? { ...p, person_id: null } : p
  ));
  const update = {
    ai_summary: out.summary || '',
    ai_facts: JSON.stringify(Array.isArray(out.facts) ? out.facts : []),
    ai_people: JSON.stringify(people),
    ai_status: 'done',
    ai_error: '',
    ai_updated_at: readAt || new Date().toISOString(),
  };
  const stillAI = (field, value) => previous != null && value === String(previous[field] ?? '');
  if (out.transcription && (!now.transcription.trim() || stillAI('transcription', now.transcription))) {
    update.transcription = out.transcription;
  }
  if (out.title && (!now.title || now.title === titleFromFileName(now.original_name)
    || (previous && now.title === String(previous.title || '').slice(0, 200)))) {
    update.title = String(out.title).slice(0, 200);
  }
  if (DOC_TYPES[out.doc_type] && (now.doc_type === 'other' || stillAI('doc_type', now.doc_type))) update.doc_type = out.doc_type;
  if (out.date_text && (!now.date_text || stillAI('date_text', now.date_text))) {
    update.date_text = out.date_text;
    update.year = extractYear(out.date_text);
  }
  if (out.place && (!now.place || stillAI('place', now.place))) update.place = out.place;
  const cols = Object.keys(update);
  db.prepare(`UPDATE documents SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(...cols.map((c) => update[c]), docId);

  let linked = 0;
  if (autoLink) {
    for (const p of people) {
      if (p.confidence === 'high' && Number.isInteger(p.person_id)) {
        linkPerson(docId, p.person_id);
        linked++;
      }
    }
  }
  return { linked, title: update.title || now.title };
}

/* ------------------------------------------------------------------ */
/* Tools the AI can use while researching or chatting                  */
/* ------------------------------------------------------------------ */

function str(v, max = 2000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function makeSaveLeadTool({ jobId, ctx, saved, fixedPersonId = null }) {
  return betaTool({
    name: 'save_lead',
    description: 'Save a record you found online that is very likely about this family, so the family can review it later. '
      + 'Only use URLs that actually appeared in your search or fetch results. Call it once per record.',
    strict: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['person_id', 'title', 'url', 'source', 'record_type', 'summary', 'why', 'confidence'],
      properties: {
        person_id: { type: 'integer', description: 'The # id of the family member this record is about.' },
        title: { type: 'string', description: 'Short title, for example "Obituary of Anna Kowalski, Scranton Times, 1968".' },
        url: { type: 'string', description: 'The exact web address of the record.' },
        source: { type: 'string', description: 'The website or archive, for example "Find a Grave" or "Library of Congress Chronicling America".' },
        record_type: { type: 'string', description: 'For example: obituary, grave, census, birth record, marriage record, death record, newspaper article, military record, immigration record, city directory, family tree, photo, book.' },
        summary: { type: 'string', description: 'What the record says, in two or three plain sentences.' },
        why: { type: 'string', description: 'Which details match the family member (names, dates, places, relatives), and anything that does not match.' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      },
    },
    run: async (input) => {
      const personId = fixedPersonId ?? input.person_id;
      if (!Number.isInteger(personId) || !getPerson(personId)) return 'Error: that person_id is not in the family tree.';
      const url = str(input.url, 1000);
      if (!/^https?:\/\//i.test(url)) return 'Error: url must start with http:// or https://';
      const confidence = ['high', 'medium', 'low'].includes(input.confidence) ? input.confidence : 'medium';
      const info = db.prepare(`INSERT INTO leads (person_id, title, url, source, record_type, summary, why, confidence, job_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(person_id, url) DO NOTHING`)
        .run(personId, str(input.title, 300), url, str(input.source, 200), str(input.record_type, 100),
          str(input.summary), str(input.why), confidence, jobId);
      if (info.changes) {
        saved.push({ person_id: personId, title: str(input.title, 300), url });
        ctx.progress(`Saved a possible record: ${str(input.title, 200)}`);
        return 'Saved.';
      }
      return 'This record was already saved earlier, no need to save it again.';
    },
  });
}

function archiveTools({ seesPrivate, ctx }) {
  const searchArchive = betaTool({
    name: 'search_archive',
    description: 'Search the words inside every document in the family archive (titles, transcriptions, notes and summaries). '
      + 'Returns matching documents with a short snippet. Try surnames, places, or other key words.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: { query: { type: 'string', description: 'Words to look for.' } },
    },
    run: async (input) => {
      const query = str(input?.query, 200);
      ctx.progress(`Looking through the family papers for "${query}"`);
      const match = ftsQuery(query);
      if (!match) return 'Please give some words to search for.';
      const rows = db.prepare(`SELECT d.id, d.title, d.doc_type, d.date_text,
          snippet(documents_fts, -1, '[', ']', ' ... ', 24) AS snip
        FROM documents_fts JOIN documents d ON d.id = documents_fts.rowid
        WHERE documents_fts MATCH ? ${seesPrivate ? '' : 'AND d.is_private = 0'} ORDER BY rank LIMIT 15`).all(match);
      if (!rows.length) return `No documents mention "${query}".`;
      return rows.map((r) => `doc ${r.id}: "${r.title}" (${DOC_TYPES[r.doc_type] || 'Other'}${r.date_text ? `, ${r.date_text}` : ''})\n  ${r.snip.replace(/\s+/g, ' ')}`).join('\n');
    },
  });

  const readDocumentTool = betaTool({
    name: 'read_document',
    description: 'Open one document from the family archive by its id. Returns its details, summary and full transcription, '
      + 'as saved when it was first read. The file itself is never sent again, so rely on this text.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['document_id'],
      properties: { document_id: { type: 'integer' } },
    },
    run: async (input) => {
      const doc = getDocument(Number(input?.document_id));
      if (!doc || (doc.is_private && !seesPrivate)) return 'There is no document with that id.';
      ctx.progress(`Opening "${doc.title}"`);
      const people = docPeople(doc.id, seesPrivate).map((p) => `#${p.id} ${p.name}`).join(', ');
      const facts = parseJSON(doc.ai_facts, []);
      const text = [
        `doc ${doc.id}: "${doc.title}"`,
        `Type: ${DOC_TYPES[doc.doc_type] || 'Other'}`,
        doc.date_text && `Date: ${doc.date_text}`,
        doc.place && `Place: ${doc.place}`,
        people && `Linked people: ${people}`,
        doc.description && `Family notes: ${doc.description}`,
        ...db.prepare('SELECT author, text FROM document_notes WHERE document_id = ? ORDER BY id').all(doc.id)
          .map((n) => `Note from ${n.author || 'family'}: ${n.text}`),
        doc.ai_summary && `Summary: ${doc.ai_summary}`,
        facts.length && `Facts: ${facts.join(' | ')}`,
        doc.transcription ? `Transcription:\n${doc.transcription.slice(0, 60000)}` : 'No transcription yet.',
        doc.ai_status !== 'done' && 'The AI has not read this one yet, so only what the family typed in is known.',
      ].filter(Boolean).join('\n');
      return text;
    },
  });

  const getPersonTool = betaTool({
    name: 'get_person',
    description: 'Get everything the family tree knows about one person by their # id: dates, places, notes, parents, '
      + 'partners, children, siblings, linked documents, and records already found online.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['person_id'],
      properties: { person_id: { type: 'integer' } },
    },
    run: async (input) => {
      const id = Number(input?.person_id);
      if (!getPerson(id)) return 'There is no person with that id.';
      return personDossier(id, seesPrivate);
    },
  });

  return [searchArchive, readDocumentTool, getPersonTool];
}

function personDossier(id, seesPrivate) {
  const p = getPerson(id);
  const s = shapePerson(p, seesPrivate);
  const rel = (list) => list.map((x) => personLine(x, seesPrivate)).join('\n  ') || 'none listed';
  const docs = db.prepare(`SELECT d.* FROM document_people dp JOIN documents d ON d.id = dp.document_id
    WHERE dp.person_id = ? ${seesPrivate ? '' : 'AND d.is_private = 0'} ORDER BY COALESCE(d.year, 99999)`).all(id);
  const leads = db.prepare("SELECT title, url, status FROM leads WHERE person_id = ? AND status <> 'dismissed'").all(id);
  const dismissed = db.prepare("SELECT url FROM leads WHERE person_id = ? AND status = 'dismissed'").all(id);
  return [
    `PERSON ${personLine(p, seesPrivate)}`,
    !s.details_hidden && p.burial_place && `Buried: ${p.burial_place}`,
    !s.details_hidden && p.bio && `Family notes: ${p.bio.slice(0, 4000)}`,
    `Parents:\n  ${rel(parentsOf(id))}`,
    `Spouses/partners:\n  ${partnersOf(id).map((x) => `${personLine(x, seesPrivate)}${x.union_date ? `; married ${x.union_date}` : ''}${x.union_place ? ` in ${x.union_place}` : ''}`).join('\n  ') || 'none listed'}`,
    `Children:\n  ${rel(childrenOf(id))}`,
    `Siblings:\n  ${rel(siblingsOf(id))}`,
    `Documents the family has about them:\n${docs.map((d) => {
      const facts = parseJSON(d.ai_facts, []);
      return `  doc ${d.id}: "${d.title}" (${DOC_TYPES[d.doc_type] || 'Other'}${d.date_text ? `, ${d.date_text}` : ''})`
        + `${d.ai_summary ? `. ${d.ai_summary.replace(/\s+/g, ' ').slice(0, 400)}` : ''}${facts.length ? ` Facts: ${facts.join(' | ').slice(0, 600)}` : ''}`;
    }).join('\n') || '  none yet'}`,
    `Records already found online (do not save these again):\n${leads.map((l) => `  ${l.title} ${l.url} (${l.status})`).join('\n') || '  none yet'}`,
    dismissed.length && `Records the family marked as NOT about this person (skip them):\n${dismissed.map((l) => `  ${l.url}`).join('\n')}`,
  ].filter(Boolean).join('\n');
}

function logToolCalls(message, ctx) {
  for (const block of message.content) {
    if (block.type === 'server_tool_use' && block.name === 'web_search' && block.input?.query) {
      ctx.progress(`Searching the web for "${block.input.query}"`);
    } else if (block.type === 'server_tool_use' && block.name === 'web_fetch' && block.input?.url) {
      ctx.progress(`Reading a web page: ${block.input.url}`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 2. Researching one person online                                     */
/* ------------------------------------------------------------------ */

export function queueResearch(personId, { userId = null } = {}) {
  const p = getPerson(personId);
  if (!p) throw httpError(404, 'That person was not found.');
  if (p.living) {
    throw httpError(400, 'To protect privacy, online research only runs for people who have passed away. '
      + 'If this person has passed, untick "Still living" on their page first.');
  }
  const running = db.prepare(`SELECT id FROM jobs WHERE kind = 'research' AND target_id = ? AND status IN ('queued', 'running')`).get(personId);
  if (running) return running.id;
  getClient();
  checkBudget();
  return createJob({ kind: 'research', targetId: personId, userId, run: (ctx) => researchPerson(personId, ctx) });
}

const RESEARCH_SYSTEM = `You are a careful genealogy researcher helping a family find records about their ancestors that they do not have yet.

Search the web for records about the one person you are given: obituaries and death notices, graves and cemetery records (Find a Grave, BillionGraves), census entries, birth, marriage and death indexes, church records, newspaper mentions (Chronicling America and other digitized newspapers), military and draft records, immigration and passenger lists (for example Ellis Island), naturalization papers, city directories, school yearbooks, and shared family trees (FamilySearch, WikiTree, Geni). Records behind a paywall (Ancestry, Newspapers.com, MyHeritage) are still worth saving if the search result itself shows the match.

Be skeptical. Many people share names. Only save a record when several details match: name plus dates, places, spouse, parents or children. Say in "why" exactly what matches and what does not. Never make up a web address; only save URLs that appeared in your results. Do not save the same record twice, and skip records the family has already found or dismissed.

Use save_lead for each good record as you find it. When you are done, write a short report for the family in plain, friendly English: what you found, what it adds to what they know, and two or three ideas for where to look next (for example a county courthouse, a church, or a local historical society). Keep the report under 250 words and do not use headings.`;

async function researchPerson(personId, ctx) {
  const p = getPerson(personId);
  if (!p) throw new Error('This person was deleted.');
  const saved = [];
  ctx.progress(`Gathering what the family already knows about ${displayName(p)}`);
  const runner = getClient().beta.messages.toolRunner({
    ...requestBase('high', 'research'),
    max_tokens: 16000,
    max_iterations: 25,
    system: RESEARCH_SYSTEM,
    tools: [
      { ...WEB_SEARCH, max_uses: 15 },
      { ...WEB_FETCH, max_uses: 10 },
      makeSaveLeadTool({ jobId: ctx.id, ctx, saved, fixedPersonId: personId }),
    ],
    messages: [{
      role: 'user',
      content: `Please research this family member online and save every good record you find.\n\n${personDossier(personId, true)}`,
    }],
  });
  let last = null;
  let stoppedForBudget = false;
  for await (const message of runner) {
    recordUsage(message, { jobId: ctx.id, kind: 'research' });
    logToolCalls(message, ctx);
    last = message;
    if (overBudget()) {
      stoppedForBudget = true;
      break;
    }
  }
  if (!last) throw new Error('The AI did not answer.');
  if (stoppedForBudget) {
    return { report: `The search stopped early because this month's AI spending limit was reached. ${saved.length ? 'Anything it found before stopping is saved below.' : ''}`, saved };
  }
  checkStop(last);
  return { report: textOf(last), saved };
}

/* ------------------------------------------------------------------ */
/* 3. Chatting with the family archive assistant                       */
/* ------------------------------------------------------------------ */

const VISITOR_CHAT_LIMIT = Number(process.env.VISITOR_CHAT_DAILY_LIMIT || 25);
export const VISITORS_CAN_CHAT = ['1', 'true', 'yes'].includes(String(process.env.ASSISTANT_FOR_VISITORS || '').toLowerCase());

function chatSystemPrompt(family) {
  return `You are the family archive assistant on a private family history website. You help relatives explore their family tree and old documents, answer questions about their ancestors, and look for more records online.

How to work:
- The family tree and document list below are your starting point. Use search_archive to search inside the documents, read_document to read one in full, and get_person for everything about one person.
- Use web_search and web_fetch to look for records online when it would help, for example obituaries, graves, census entries, old newspaper stories, immigration and military records.${family ? ' When you find a record that very likely belongs to someone in the tree, save it with save_lead so the family can review it.' : ''}
- Be honest about what is known for sure, what is likely, and what is a guess. Many people share names, so check dates and places before saying a record matches.
- Write in plain, warm, everyday English. Keep answers fairly short unless asked for more.
- When you mention someone from the tree, write it as [[person:ID|Name]], and a document as [[doc:ID|Title]], so the website can turn them into links. Example: [[person:12|Anna Kowalski]] wrote [[doc:40|a letter to her sister]] in 1931.
- Some people are marked as living with private details. Do not try to find or share private details about living people.

The family tree (each person has a # id):
${familyIndex(family) || '(no one has been added yet)'}

Documents in the archive:
${documentIndex(family)}`;
}

// history: [{ role: 'user' | 'assistant', content: string }], last one from the user.
// family is true for signed in family members who may use the AI; they see
// private details and can save records. Otherwise it is a visitor.
export function queueChat(history, { family, userId = null }) {
  if (!family) {
    if (!VISITORS_CAN_CHAT) throw httpError(403, 'Please sign in with your family account to use the assistant.');
    if (jobsToday('chat_visitor') >= VISITOR_CHAT_LIMIT) {
      throw httpError(429, 'The assistant has answered as many visitor questions as it can today. Please try again tomorrow.');
    }
  }
  getClient();
  const messages = [];
  for (const m of Array.isArray(history) ? history.slice(-24) : []) {
    const role = m?.role === 'assistant' ? 'assistant' : 'user';
    const content = str(m?.content, 20000);
    if (!content) continue;
    if (messages.length && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content += `\n\n${content}`;
    } else {
      messages.push({ role, content });
    }
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') throw httpError(400, 'Please type a question.');
  checkBudget();
  return createJob({
    kind: family ? 'chat' : 'chat_visitor',
    userId,
    lane: 'interactive',
    input: { question: messages[messages.length - 1].content.slice(0, 500) },
    run: (ctx) => chat(messages, { family, ctx }),
  });
}

async function chat(messages, { family, ctx }) {
  const saved = [];
  const tools = [
    ...archiveTools({ seesPrivate: family, ctx }),
    { ...WEB_SEARCH, max_uses: 8 },
    { ...WEB_FETCH, max_uses: 6 },
  ];
  if (family) tools.push(makeSaveLeadTool({ jobId: ctx.id, ctx, saved }));
  ctx.progress('Thinking about your question');
  const runner = getClient().beta.messages.toolRunner({
    ...requestBase('medium', 'research'),
    max_tokens: 16000,
    max_iterations: 15,
    system: [{ type: 'text', text: chatSystemPrompt(family), cache_control: { type: 'ephemeral' } }],
    tools,
    messages,
  });
  let last = null;
  for await (const message of runner) {
    recordUsage(message, { jobId: ctx.id, kind: family ? 'chat' : 'chat_visitor' });
    logToolCalls(message, ctx);
    last = message;
  }
  if (!last) throw new Error('The AI did not answer.');
  checkStop(last);
  const answer = textOf(last);
  if (!answer && last.stop_reason === 'tool_use') {
    return { answer: 'I ran out of steps before finishing. Try asking a narrower question.', saved };
  }
  return { answer: answer || 'Sorry, I could not come up with an answer.', saved };
}
