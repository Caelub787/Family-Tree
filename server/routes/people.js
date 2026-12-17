import { Router } from 'express';
import { db } from '../db.js';
import { requireView, requireEditor } from '../auth.js';
import {
  cleanPersonInput, shapePerson, getPerson, parentsOf, childrenOf, partnersOf, siblingsOf,
  addParent, addPartner, httpError, treeData, displayName,
} from '../services/people.js';
import { listDocuments } from '../services/documents.js';

const router = Router();

function idParam(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Bad id.');
  return id;
}

function mustGetPerson(id) {
  const p = getPerson(id);
  if (!p) throw httpError(404, 'That person was not found.');
  return p;
}

router.get('/tree', requireView, (req, res) => {
  res.json({ people: treeData(req.isEditor) });
});

router.get('/people', requireView, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM people ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE').all();
  if (q) {
    rows = rows.filter((p) =>
      [p.first_name, p.middle_name, p.last_name, p.maiden_name, p.nickname].join(' ').toLowerCase().includes(q));
  }
  const counts = new Map(db.prepare(`SELECT dp.person_id, COUNT(*) AS n FROM document_people dp
    JOIN documents d ON d.id = dp.document_id ${req.isEditor ? '' : 'WHERE d.is_private = 0'}
    GROUP BY dp.person_id`).all().map((r) => [r.person_id, r.n]));
  res.json({
    people: rows.map((p) => {
      const s = shapePerson(p, req.isEditor);
      return {
        id: s.id, display_name: s.display_name, full_name: s.full_name, life_span: s.life_span, sex: s.sex,
        last_name: s.last_name, maiden_name: s.maiden_name, birth_place: s.birth_place, photo_url: s.photo_url,
        doc_count: counts.get(p.id) || 0,
      };
    }),
  });
});

router.get('/people/:id', requireView, (req, res) => {
  const id = idParam(req.params.id);
  const p = mustGetPerson(id);
  const shape = (x) => {
    const s = shapePerson(x, req.isEditor);
    return { id: s.id, display_name: s.display_name, life_span: s.life_span, sex: s.sex, photo_url: s.photo_url };
  };
  const partners = partnersOf(id).map((x) => ({
    ...shape(x),
    partnership_id: x.partnership_id,
    kind: x.kind,
    union_date: req.isEditor || !(x.living && p.living) ? x.union_date : '',
    union_place: req.isEditor || !(x.living && p.living) ? x.union_place : '',
    union_end: x.union_end,
  }));
  const leads = db.prepare(`SELECT * FROM leads WHERE person_id = ? ${req.isEditor ? '' : "AND status = 'saved'"}
    ORDER BY CASE status WHEN 'saved' THEN 0 WHEN 'new' THEN 1 ELSE 2 END,
    CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, id DESC`).all(id);
  const lastResearch = req.isEditor
    ? db.prepare(`SELECT id, status, created_at, result FROM jobs WHERE kind = 'research' AND target_id = ?
        ORDER BY created_at DESC LIMIT 1`).get(id)
    : null;
  res.json({
    person: shapePerson(p, req.isEditor),
    parents: parentsOf(id).map(shape),
    partners,
    children: childrenOf(id).map(shape),
    siblings: siblingsOf(id).map(shape),
    documents: listDocuments({ personId: id, isEditor: req.isEditor, limit: 500 }).items,
    leads,
    last_research: lastResearch ? { ...lastResearch, result: lastResearch.result ? JSON.parse(lastResearch.result) : null } : null,
  });
});

// Create a person. Optionally connect them to someone in the same step:
// { relation: 'parent' | 'child' | 'spouse', relative_id }
router.post('/people', requireEditor, (req, res) => {
  const data = cleanPersonInput(req.body);
  if (!data.first_name && !data.last_name && !data.nickname) throw httpError(400, 'Please enter at least a first or last name.');
  const relation = req.body.relation;
  const relativeId = req.body.relative_id ? idParam(req.body.relative_id) : null;
  if (relativeId) mustGetPerson(relativeId);
  const id = db.transaction(() => {
    const cols = Object.keys(data);
    const info = db.prepare(`INSERT INTO people (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => data[c]));
    const newId = Number(info.lastInsertRowid);
    if (relativeId) connect(relativeId, relation, newId, req.body);
    return newId;
  })();
  if (!db.prepare("SELECT value FROM settings WHERE key = 'root_person_id'").get()) {
    db.prepare("INSERT INTO settings(key, value) VALUES ('root_person_id', ?)").run(String(id));
  }
  res.status(201).json({ id });
});

// relation describes what `otherId` is to `personId`.
function connect(personId, relation, otherId, extra = {}) {
  if (relation === 'parent') addParent(personId, otherId);
  else if (relation === 'child') {
    addParent(otherId, personId);
    // If the child was added from someone with exactly one partner, that partner is
    // very likely the other parent. The form sends other_parent_id when chosen.
    if (extra.other_parent_id) addParent(otherId, idParam(extra.other_parent_id));
  } else if (relation === 'spouse') addPartner(personId, otherId, extra);
  else throw httpError(400, 'Unknown relationship.');
}

router.put('/people/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  mustGetPerson(id);
  const data = cleanPersonInput(req.body, { partial: true });
  if ('photo_doc_id' in req.body) data.photo_doc_id = req.body.photo_doc_id ? idParam(req.body.photo_doc_id) : null;
  const cols = Object.keys(data);
  if (cols.length) {
    db.prepare(`UPDATE people SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(...cols.map((c) => data[c]), id);
  }
  res.json({ ok: true });
});

router.delete('/people/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  mustGetPerson(id);
  db.prepare('DELETE FROM people WHERE id = ?').run(id);
  const root = db.prepare("SELECT value FROM settings WHERE key = 'root_person_id'").get();
  if (root && Number(root.value) === id) {
    const next = db.prepare('SELECT id FROM people ORDER BY id LIMIT 1').get();
    if (next) db.prepare("UPDATE settings SET value = ? WHERE key = 'root_person_id'").run(String(next.id));
    else db.prepare("DELETE FROM settings WHERE key = 'root_person_id'").run();
  }
  res.json({ ok: true });
});

router.post('/people/:id/relations', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const other = idParam(req.body.other_id);
  mustGetPerson(id);
  mustGetPerson(other);
  db.transaction(() => connect(id, req.body.relation, other, req.body))();
  res.json({ ok: true });
});

router.delete('/people/:id/relations', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const other = idParam(req.body.other_id);
  const relation = req.body.relation;
  if (relation === 'parent') db.prepare('DELETE FROM parent_child WHERE child_id = ? AND parent_id = ?').run(id, other);
  else if (relation === 'child') db.prepare('DELETE FROM parent_child WHERE child_id = ? AND parent_id = ?').run(other, id);
  else if (relation === 'spouse') {
    const [a, b] = id < other ? [id, other] : [other, id];
    db.prepare('DELETE FROM partnerships WHERE person1_id = ? AND person2_id = ?').run(a, b);
  } else throw httpError(400, 'Unknown relationship.');
  res.json({ ok: true });
});

router.put('/partnerships/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const fields = {};
  for (const k of ['kind', 'start_date', 'start_place', 'end_date', 'notes']) {
    if (k in req.body) fields[k] = String(req.body[k] ?? '').trim().slice(0, 1000);
  }
  const cols = Object.keys(fields);
  if (cols.length) {
    db.prepare(`UPDATE partnerships SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
      .run(...cols.map((c) => fields[c]), id);
  }
  res.json({ ok: true });
});

router.get('/leads', requireEditor, (req, res) => {
  const status = ['new', 'saved', 'dismissed'].includes(req.query.status) ? req.query.status : null;
  const rows = db.prepare(`SELECT l.*, p.first_name, p.last_name FROM leads l LEFT JOIN people p ON p.id = l.person_id
    ${status ? 'WHERE l.status = ?' : ''} ORDER BY l.id DESC LIMIT 500`).all(...(status ? [status] : []));
  res.json({ leads: rows.map((l) => ({ ...l, person_name: l.person_id ? displayName(l) : '' })) });
});

router.put('/leads/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const status = req.body.status;
  if (!['new', 'saved', 'dismissed'].includes(status)) throw httpError(400, 'Unknown status.');
  db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(status, id);
  res.json({ ok: true });
});

router.delete('/leads/:id', requireEditor, (req, res) => {
  db.prepare('DELETE FROM leads WHERE id = ?').run(idParam(req.params.id));
  res.json({ ok: true });
});

export default router;
