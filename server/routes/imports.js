// Bringing in family tree files (GEDCOM, from Ancestry and the like), checking
// people who might be the same person, and joining duplicates.
import { Router } from 'express';
import multer from 'multer';
import { db, getSetting, parseJSON } from '../db.js';
import { requireEditor } from '../auth.js';
import { httpError, shapePerson, displayName } from '../services/people.js';
import { importGedcomFiles } from '../services/gedcom.js';
import { mergePeople, findDoubles } from '../services/merge.js';
import { keepChange, setChangeInfo } from '../services/history.js';

const router = Router();
// A few files at a time. Most Ancestry files are a few megabytes.
const gedUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 10 } });

const idParam = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'Bad id.');
  return n;
};

// GEDCOM files are usually UTF-8, but older programs save them other ways.
function readText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  const head = buf.subarray(0, 4000).toString('latin1');
  if (/\n\s*1\s+CHAR\s+(ANSI|WINDOWS|IBM|ASCII)/i.test(head)) return new TextDecoder('windows-1252').decode(buf);
  return buf.toString('utf8');
}

router.post('/import/gedcom', requireEditor, keepChange(gedUpload.fields([{ name: 'files', maxCount: 10 }, { name: 'file', maxCount: 1 }])), (req, res) => {
  const uploads = [...(req.files?.files || []), ...(req.files?.file || [])];
  if (!uploads.length) throw httpError(400, 'Please choose one or more .ged files.');
  const files = uploads.map((f) => {
    const text = readText(f.buffer);
    if (!/^\s*\uFEFF?0\s+HEAD/m.test(text.slice(0, 2000))) {
      throw httpError(400, `"${f.originalname}" does not look like a family tree (.ged) file. Nothing was brought in.`);
    }
    return { name: f.originalname, text };
  });
  const report = importGedcomFiles(files, { userId: req.user?.id || null });
  setChangeInfo({ summary: `Brought in ${files.map((f) => f.name).join(', ')} (${report.added} added, ${report.linked} matched)` });
  res.json(report);
});

/* ---------- Checking the results ---------- */

function relativesOf(id) {
  const names = (rows) => rows.map((r) => ({ id: r.id, name: displayName(r) }));
  return {
    parents: names(db.prepare('SELECT p.* FROM parent_child pc JOIN people p ON p.id = pc.parent_id WHERE pc.child_id = ?').all(id)),
    partners: names(db.prepare(`SELECT p.* FROM partnerships pt JOIN people p
      ON p.id = CASE WHEN pt.person1_id = ? THEN pt.person2_id ELSE pt.person1_id END
      WHERE pt.person1_id = ? OR pt.person2_id = ?`).all(id, id, id)),
    children: names(db.prepare('SELECT p.* FROM parent_child pc JOIN people p ON p.id = pc.child_id WHERE pc.parent_id = ? ORDER BY p.birth_date').all(id)),
  };
}

// What someone needs to see to tell if two records are the same person.
function card(id) {
  const p = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!p) return null;
  const s = shapePerson(p, true);
  const from = db.prepare('SELECT file_name FROM import_sources WHERE person_id = ? AND tree_key != ? ORDER BY imported_at DESC LIMIT 1').get(id, 'uid');
  const docs = db.prepare('SELECT COUNT(*) AS n FROM document_people WHERE person_id = ?').get(id).n;
  return {
    id,
    display_name: s.display_name,
    full_name: s.full_name,
    life_span: s.life_span,
    sex: p.sex,
    photo_url: s.photo_url,
    birth: [p.birth_date, p.birth_place].filter(Boolean).join(', '),
    death: [p.death_date, p.death_place].filter(Boolean).join(', '),
    from_file: from?.file_name || '',
    doc_count: docs,
    has_account: !!db.prepare('SELECT 1 FROM users WHERE person_id = ?').get(id),
    ...relativesOf(id),
  };
}

// Groups of people who aren't connected to the main tree by any parent, child
// or partner link.
function islands() {
  const ids = db.prepare('SELECT id FROM people').all().map((r) => r.id);
  const adj = new Map(ids.map((id) => [id, []]));
  for (const l of db.prepare('SELECT parent_id AS a, child_id AS b FROM parent_child UNION ALL SELECT person1_id, person2_id FROM partnerships').all()) {
    adj.get(l.a)?.push(l.b);
    adj.get(l.b)?.push(l.a);
  }
  const groupOf = new Map();
  const groups = [];
  for (const id of ids) {
    if (groupOf.has(id)) continue;
    const g = [];
    const stack = [id];
    groupOf.set(id, groups.length);
    while (stack.length) {
      const cur = stack.pop();
      g.push(cur);
      for (const n of adj.get(cur) || []) {
        if (!groupOf.has(n)) {
          groupOf.set(n, groups.length);
          stack.push(n);
        }
      }
    }
    groups.push(g);
  }
  if (!groups.length) return { main: 0, groups: [] };
  const root = Number(getSetting('root_person_id', '0'));
  const mainIdx = groupOf.has(root) ? groupOf.get(root) : groups.reduce((best, g, i) => (g.length > groups[best].length ? i : best), 0);
  const others = groups.map((g, i) => ({ g, i })).filter((x) => x.i !== mainIdx).sort((a, b) => b.g.length - a.g.length);
  return {
    main: groups[mainIdx].length,
    total: others.length,
    groups: others.slice(0, 40).map(({ g }) => {
      const rows = g.map((id) => db.prepare('SELECT * FROM people WHERE id = ?').get(id));
      // Oldest first, so the group reads like a family.
      rows.sort((a, b) => (Number((a.birth_date.match(/\d{4}/) || [9999])[0]) - Number((b.birth_date.match(/\d{4}/) || [9999])[0])) || a.id - b.id);
      return {
        size: g.length,
        people: rows.slice(0, 6).map((p) => {
          const s = shapePerson(p, true);
          return { id: p.id, display_name: s.display_name, life_span: s.life_span, photo_url: s.photo_url };
        }),
      };
    }),
  };
}

router.get('/import/review', requireEditor, (req, res) => {
  const rows = db.prepare(`SELECT * FROM merge_suggestions WHERE status = 'open' ORDER BY score DESC, id LIMIT 60`).all();
  const open = db.prepare(`SELECT COUNT(*) AS n FROM merge_suggestions WHERE status = 'open'`).get().n;
  const suggestions = rows.map((r) => ({
    id: r.id,
    score: r.score,
    reasons: parseJSON(r.reasons, []),
    source: r.source,
    person: card(r.person_id),
    other: card(r.other_id),
  })).filter((s) => s.person && s.other);
  res.json({ open, suggestions, islands: islands(), sources: db.prepare(`SELECT file_name, COUNT(*) AS people, MAX(imported_at) AS at
    FROM import_sources WHERE tree_key != 'uid' GROUP BY tree_key ORDER BY at DESC LIMIT 20`).all() });
});

// Look over everyone already on the tree for doubles.
router.post('/import/check-tree', requireEditor, (req, res) => {
  setChangeInfo({ summary: 'Looked for people on the tree twice' });
  res.json(findDoubles());
});

router.post('/merge-suggestions/:id/merge', requireEditor, (req, res) => {
  const s = db.prepare('SELECT * FROM merge_suggestions WHERE id = ?').get(idParam(req.params.id));
  if (!s) throw httpError(404, 'That was already sorted out.');
  // Keep whoever was here first, unless the newer one has the family account.
  let [keep, drop] = [s.other_id, s.person_id];
  const keepId = Number(req.body?.keep_id);
  if (keepId === s.person_id) [keep, drop] = [s.person_id, s.other_id];
  else if (!keepId && db.prepare('SELECT 1 FROM users WHERE person_id = ?').get(drop)) [keep, drop] = [drop, keep];
  const names = [keep, drop].map((id) => displayName(db.prepare('SELECT * FROM people WHERE id = ?').get(id)));
  const report = mergePeople(keep, drop);
  setChangeInfo({ summary: `Joined ${names[1]} into ${names[0]}` });
  res.json({ ok: true, kept: keep, ...report });
});

router.post('/merge-suggestions/:id/dismiss', requireEditor, (req, res) => {
  const s = db.prepare('SELECT * FROM merge_suggestions WHERE id = ?').get(idParam(req.params.id));
  const r = db.prepare("UPDATE merge_suggestions SET status = 'dismissed' WHERE id = ?").run(idParam(req.params.id));
  if (!r.changes) throw httpError(404, 'That was already sorted out.');
  const nameOf = (id) => displayName(db.prepare('SELECT * FROM people WHERE id = ?').get(id));
  setChangeInfo({ summary: `Said ${nameOf(s.person_id)} and ${nameOf(s.other_id)} are different people` });
  res.json({ ok: true });
});

// Join any two people: this one stays, the other is folded into it.
router.post('/people/:id/merge', requireEditor, (req, res) => {
  const keep = idParam(req.params.id);
  const drop = idParam(req.body?.other_id);
  const names = [keep, drop].map((id) => displayName(db.prepare('SELECT * FROM people WHERE id = ?').get(id)));
  const report = mergePeople(keep, drop);
  setChangeInfo({ summary: `Joined ${names[1]} into ${names[0]}` });
  res.json({ ok: true, kept: keep, ...report });
});

// Side by side details before joining two people by hand.
router.get('/people/:id/compare/:other', requireEditor, (req, res) => {
  const a = card(idParam(req.params.id));
  const b = card(idParam(req.params.other));
  if (!a || !b) throw httpError(404, 'One of those people is not on the tree any more.');
  res.json({ person: a, other: b });
});

export default router;
