import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { db, parseJSON } from '../db.js';
import { AVATAR_DIR } from '../config.js';
import { requireView, requireEditor, requireFamily } from '../auth.js';
import {
  cleanPersonInput, shapePerson, getPerson, parentsOf, childrenOf, partnersOf, siblingsOf,
  addParent, addPartner, httpError, treeData, displayName, cleanPartnership, setParentKind, PARENT_KINDS,
  setParentGuess, cleanGuess, parentHints, skipParentHint, couldBeLiving, looksLiving,
} from '../services/people.js';
import { listDocuments } from '../services/documents.js';
import { relationsTo } from '../services/kinship.js';
import { canEditPerson, canDeletePerson, canUseAI } from '../services/permissions.js';
import { insertPerson } from '../services/placement.js';
import { trashFile, keepChange, setChangeInfo } from '../services/history.js';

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

// Who the labels ("your mother") are worked out from. Family accounts use the
// person they are on the tree, and people who came in with a code use who they
// picked after typing it. Visitors can pick who they are with "Who are you?",
// sent as the X-Viewer header. It only changes the labels, never what anyone
// is allowed to see or do.
const myPersonId = (req) => {
  if (req.user) return req.user.person_id || null;
  if (req.asPerson) return req.asPerson;
  const id = Number(req.get('x-viewer'));
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare('SELECT 1 FROM people WHERE id = ?').get(id) ? id : null;
};

const otherNamesText = (p) => parseJSON(p.other_names, []).map((n) => n.name).join(' ');

router.get('/tree', requireView, (req, res) => {
  res.json({ people: treeData(req.isFamily, myPersonId(req)), me: myPersonId(req) });
});

router.get('/people', requireView, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM people ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE').all();
  if (q) {
    rows = rows.filter((p) =>
      [p.first_name, p.middle_name, p.last_name, p.maiden_name, p.nickname, otherNamesText(p)].join(' ').toLowerCase().includes(q));
  }
  const counts = new Map(db.prepare(`SELECT dp.person_id, COUNT(*) AS n FROM document_people dp
    JOIN documents d ON d.id = dp.document_id ${req.isFamily ? '' : 'WHERE d.is_private = 0'}
    GROUP BY dp.person_id`).all().map((r) => [r.person_id, r.n]));
  const claimed = new Set(db.prepare('SELECT person_id FROM users WHERE person_id IS NOT NULL').all().map((r) => r.person_id));
  const relTo = relationsTo(myPersonId(req));
  res.json({
    people: rows.map((p) => {
      const s = shapePerson(p, req.isFamily);
      const rel = relTo(p.id);
      return {
        id: s.id, display_name: s.display_name, full_name: s.full_name, life_span: s.life_span, sex: s.sex,
        last_name: s.last_name, maiden_name: s.maiden_name, birth_place: s.birth_place, photo_url: s.photo_url,
        aka: s.details_hidden ? '' : [s.nickname, ...s.other_names.map((n) => n.name)].filter(Boolean).join(' · '),
        living: !!p.living, maybe_living: couldBeLiving(p), doc_count: counts.get(p.id) || 0, has_account: req.isFamily ? claimed.has(p.id) : undefined,
        relationship: rel, is_me: p.id === myPersonId(req),
        // For the birthdays coming up on the Me page. Family only.
        birth_date: req.isFamily ? s.birth_date || '' : undefined,
      };
    }),
  });
});

router.get('/people/:id', requireView, (req, res) => {
  const id = idParam(req.params.id);
  const p = mustGetPerson(id);
  const relTo = relationsTo(myPersonId(req));
  const shape = (x) => {
    const s = shapePerson(x, req.isFamily);
    return {
      id: s.id, display_name: s.display_name, life_span: s.life_span, sex: s.sex, photo_url: s.photo_url,
      living: !!x.living, maybe_living: couldBeLiving(x), relationship: relTo(x.id), link_kind: x.link_kind || undefined,
      guess: !!x.link_guess, guess_note: x.link_guess && req.isFamily ? x.link_guess_note || '' : '',
    };
  };
  const partners = partnersOf(id).map((x) => ({
    ...shape(x),
    partnership_id: x.partnership_id,
    kind: x.kind,
    union_date: req.isFamily || !(x.living && p.living) ? x.union_date : '',
    union_place: req.isFamily || !(x.living && p.living) ? x.union_place : '',
    union_end: req.isFamily || !(x.living && p.living) ? x.union_end : '',
    union_end_reason: x.union_end_reason || '',
    union_notes: req.isFamily ? x.union_notes : '',
  }));
  // Editors review everything. Family see new finds too. Visitors only see the ones an editor kept.
  const leadFilter = req.isEditor ? '' : req.isFamily ? "AND status != 'dismissed'" : "AND status = 'saved'";
  const leads = db.prepare(`SELECT * FROM leads WHERE person_id = ? ${leadFilter}
    ORDER BY CASE status WHEN 'saved' THEN 0 WHEN 'new' THEN 1 ELSE 2 END,
    CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, id DESC`).all(id);
  const lastResearch = canUseAI(req)
    ? db.prepare(`SELECT id, status, created_at, result FROM jobs WHERE kind = 'research' AND target_id = ?
        ORDER BY created_at DESC LIMIT 1`).get(id)
    : null;
  const account = req.isFamily ? db.prepare('SELECT display_name FROM users WHERE person_id = ?').get(id) : null;
  const addedBy = req.isFamily && p.created_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(p.created_by) : null;
  res.json({
    person: shapePerson(p, req.isFamily),
    relationship: relTo(id),
    is_me: id === myPersonId(req),
    account_name: account?.display_name || null,
    added_by: addedBy?.display_name || null,
    can_edit: canEditPerson(req, p),
    can_delete: canDeletePerson(req, p),
    // Marked as passed away, but nothing says they died. The page asks about it.
    maybe_still_living: req.isFamily && canEditPerson(req, p) ? looksLiving(p) : false,
    could_be_living: couldBeLiving(p),
    parents: parentsOf(id).map(shape),
    partners,
    children: childrenOf(id).map(shape),
    siblings: siblingsOf(id).map(shape),
    documents: listDocuments({ personId: id, isEditor: req.isFamily, limit: 500 }).items,
    leads,
    last_research: lastResearch ? { ...lastResearch, result: lastResearch.result ? JSON.parse(lastResearch.result) : null } : null,
    // People this might be a second copy of, from bringing in a tree file.
    // "Is X their other parent too?" Only for people who can make the link.
    parent_hints: req.isFamily ? hintsFor(req, id, shape) : { missing: [], kids: [] },
    maybe_same: req.isEditor ? db.prepare(`SELECT s.id AS suggestion_id, p.* FROM merge_suggestions s
      JOIN people p ON p.id = CASE WHEN s.person_id = ? THEN s.other_id ELSE s.person_id END
      WHERE s.status = 'open' AND (s.person_id = ? OR s.other_id = ?) ORDER BY s.score DESC LIMIT 5`).all(id, id, id)
      .map((x) => ({ suggestion_id: x.suggestion_id, ...shape(x) })) : [],
  });
});

function hintsFor(req, id, shape) {
  const hints = parentHints(id);
  const person = (pid) => {
    const x = getPerson(pid);
    return x ? { ...shape(x), can_edit: canEditPerson(req, x) } : null;
  };
  const me = person(id);
  return {
    missing: hints.missing.map((h) => ({ ...person(h.id), via: person(h.via_id), ex: h.ex, union_kind: h.kind, union_end_reason: h.end }))
      .filter((h) => h.id && (me.can_edit || h.can_edit)),
    kids: hints.kids.map((g) => {
      const parent = person(g.parent_id);
      const partner = person(g.partner_id);
      const kids = g.child_ids.map(person).filter((k) => k && (k.can_edit || partner.can_edit));
      return { parent, partner, kids, ex: g.ex };
    }).filter((g) => g.kids.length),
  };
}

// Create a person. Optionally connect them to someone in the same step:
// { relation: 'parent' | 'child' | 'spouse', relative_id }
router.post('/people', requireFamily, (req, res) => {
  const data = cleanPersonInput(req.body);
  if (!data.first_name && !data.last_name && !data.nickname) throw httpError(400, 'Please enter at least a first or last name.');
  const relation = req.body.relation;
  const relativeId = req.body.relative_id ? idParam(req.body.relative_id) : null;
  if (relativeId) mustGetPerson(relativeId);
  const id = db.transaction(() => {
    const newId = insertPerson(data, req.user?.id);
    if (relativeId) connect(relativeId, relation, newId, req.body);
    return newId;
  })();
  res.status(201).json({ id });
});

// relation describes what `otherId` is to `personId`. link_kind says how a
// parent and child are related (birth, adopted, step, foster, guardian).
// guess and guess_note mark the new link as a guess.
function connect(personId, relation, otherId, extra = {}) {
  const linkKind = PARENT_KINDS[extra.link_kind] ? extra.link_kind : 'birth';
  const guess = cleanGuess(extra);
  if (relation === 'parent') addParent(personId, otherId, linkKind, guess);
  else if (relation === 'child') {
    addParent(otherId, personId, linkKind, guess);
    // If the child was added from someone with a partner, that partner is
    // very likely the other parent. The form sends other_parent_id when chosen.
    if (extra.other_parent_id) addParent(otherId, idParam(extra.other_parent_id), linkKind, guess);
  } else if (relation === 'sibling') {
    // A brother or sister shares this person's parents (birth or adopted).
    const parents = parentsOf(personId).filter((x) => x.link_kind === 'birth' || x.link_kind === 'adopted');
    if (!parents.length) throw httpError(400, 'Add a parent first, then brothers and sisters can hang off them.');
    for (const parent of parents) addParent(otherId, parent.id, parent.link_kind, guess);
  } else if (relation === 'spouse') addPartner(personId, otherId, cleanPartnership(extra));
  else throw httpError(400, 'Unknown relationship.');
}

function mustEdit(req, person) {
  if (!canEditPerson(req, person)) {
    throw httpError(403, `Only an editor or whoever added ${displayName(person)} can change their details.`);
  }
}

// Family members can link two people if they are allowed to edit either one.
function mustEditEither(req, a, b) {
  if (!canEditPerson(req, a) && !canEditPerson(req, b)) {
    throw httpError(403, 'Only an editor can change links between people you did not add.');
  }
}

router.put('/people/:id', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const person = mustGetPerson(id);
  mustEdit(req, person);
  const data = cleanPersonInput(req.body, { partial: true });
  if ('photo_doc_id' in req.body) data.photo_doc_id = req.body.photo_doc_id ? idParam(req.body.photo_doc_id) : null;
  const cols = Object.keys(data);
  if (cols.length) {
    db.prepare(`UPDATE people SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(...cols.map((c) => data[c]), id);
  }
  res.json({ ok: true });
});

router.delete('/people/:id', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const person = mustGetPerson(id);
  if (!canDeletePerson(req, person)) throw httpError(403, 'Only an editor or whoever added this person can delete them.');
  db.prepare('DELETE FROM people WHERE id = ?').run(id);
  removeAvatar(person.avatar_file);
  const root = db.prepare("SELECT value FROM settings WHERE key = 'root_person_id'").get();
  if (root && Number(root.value) === id) {
    const next = db.prepare('SELECT id FROM people ORDER BY id LIMIT 1').get();
    if (next) db.prepare("UPDATE settings SET value = ? WHERE key = 'root_person_id'").run(String(next.id));
    else db.prepare("DELETE FROM settings WHERE key = 'root_person_id'").run();
  }
  res.json({ ok: true });
});

router.post('/people/:id/relations', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const other = idParam(req.body.other_id);
  mustEditEither(req, mustGetPerson(id), mustGetPerson(other));
  db.transaction(() => connect(id, req.body.relation, other, req.body))();
  res.json({ ok: true });
});

router.delete('/people/:id/relations', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const other = idParam(req.body.other_id);
  mustEditEither(req, mustGetPerson(id), mustGetPerson(other));
  const relation = req.body.relation;
  if (relation === 'parent') db.prepare('DELETE FROM parent_child WHERE child_id = ? AND parent_id = ?').run(id, other);
  else if (relation === 'child') db.prepare('DELETE FROM parent_child WHERE child_id = ? AND parent_id = ?').run(other, id);
  else if (relation === 'spouse') {
    const [a, b] = id < other ? [id, other] : [other, id];
    db.prepare('DELETE FROM partnerships WHERE person1_id = ? AND person2_id = ?').run(a, b);
  } else throw httpError(400, 'Unknown relationship.');
  res.json({ ok: true });
});

router.put('/partnerships/:id', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const pt = db.prepare('SELECT * FROM partnerships WHERE id = ?').get(id);
  if (!pt) throw httpError(404, 'Not found.');
  mustEditEither(req, mustGetPerson(pt.person1_id), mustGetPerson(pt.person2_id));
  const fields = cleanPartnership(req.body);
  const cols = Object.keys(fields);
  if (cols.length) {
    db.prepare(`UPDATE partnerships SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
      .run(...cols.map((c) => fields[c]), id);
  }
  res.json({ ok: true });
});

// Change how a parent and child are related (birth, adopted, step, foster or
// guardian), or whether the link is a guess.
router.put('/parent-links', requireFamily, (req, res) => {
  const parentId = idParam(req.body.parent_id);
  const childId = idParam(req.body.child_id);
  mustEditEither(req, mustGetPerson(parentId), mustGetPerson(childId));
  const exists = db.prepare('SELECT 1 FROM parent_child WHERE child_id = ? AND parent_id = ?').get(childId, parentId);
  if (!exists) throw httpError(404, 'Those two are not linked as parent and child.');
  db.transaction(() => {
    if (req.body.kind) setParentKind(childId, parentId, String(req.body.kind));
    setParentGuess(childId, parentId, req.body);
  })();
  res.json({ ok: true });
});

// Add one parent to several children at once, like a dad nobody linked to
// any of the kids yet. All or nothing, so it undoes as one change.
router.post('/parent-links/bulk', requireFamily, (req, res) => {
  const parentId = idParam(req.body.parent_id);
  const parent = mustGetPerson(parentId);
  const childIds = [...new Set((Array.isArray(req.body.child_ids) ? req.body.child_ids : []).map(idParam))];
  if (!childIds.length) throw httpError(400, 'Pick at least one person.');
  if (childIds.length > 100) throw httpError(400, 'That is too many at once.');
  const kind = PARENT_KINDS[req.body.kind] ? req.body.kind : 'birth';
  const kids = childIds.map(mustGetPerson);
  for (const kid of kids) mustEditEither(req, parent, kid);
  db.transaction(() => {
    for (const kid of kids) addParent(kid.id, parentId, kind);
  })();
  setChangeInfo({ summary: `Added ${displayName(parent)} as a parent of ${kids.map(displayName).join(', ')}`.slice(0, 300) });
  res.json({ ok: true, added: kids.length });
});

// "No, that's not their parent": stop suggesting it.
router.post('/parent-hints/skip', requireFamily, (req, res) => {
  const parentId = idParam(req.body.parent_id);
  const parent = mustGetPerson(parentId);
  const childIds = [...new Set((Array.isArray(req.body.child_ids) ? req.body.child_ids : []).map(idParam))].slice(0, 100);
  const kids = childIds.map(mustGetPerson);
  for (const kid of kids) mustEditEither(req, parent, kid);
  db.transaction(() => {
    for (const kid of kids) skipParentHint(kid.id, parentId);
  })();
  res.json({ ok: true });
});

// Profile photos. The browser sends a square crop; we store a small copy.
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

// Old photos are kept for a while, so undoing a change can bring them back.
function removeAvatar(fileName) {
  if (fileName) trashFile(path.basename(fileName), 'avatar');
}

router.post('/people/:id/photo', requireFamily, keepChange(photoUpload.single('photo')), async (req, res) => {
  const id = idParam(req.params.id);
  const person = mustGetPerson(id);
  mustEdit(req, person);
  if (!req.file) throw httpError(400, 'No photo was received.');
  const name = `p${id}-${crypto.randomBytes(6).toString('hex')}.webp`;
  try {
    await sharp(req.file.buffer, { failOn: 'none' })
      .rotate()
      .resize(480, 480, { fit: 'cover', position: 'attention' })
      .webp({ quality: 86 })
      .toFile(path.join(AVATAR_DIR, name));
  } catch {
    throw httpError(400, 'That photo could not be opened. Try a JPG or PNG.');
  }
  db.prepare('UPDATE people SET avatar_file = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, id);
  removeAvatar(person.avatar_file);
  res.json({ photo_url: `/files/avatar/${name}` });
});

router.delete('/people/:id/photo', requireFamily, (req, res) => {
  const id = idParam(req.params.id);
  const person = mustGetPerson(id);
  mustEdit(req, person);
  db.prepare('UPDATE people SET avatar_file = \'\', photo_doc_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
  removeAvatar(person.avatar_file);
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
