import { db, extractYear } from '../db.js';
import { loadGraph, relationsTo } from './kinship.js';

export const PERSON_FIELDS = [
  'first_name', 'middle_name', 'last_name', 'maiden_name', 'nickname', 'sex',
  'birth_date', 'birth_place', 'death_date', 'death_place', 'burial_place',
  'occupation', 'living', 'bio',
];

export function cleanPersonInput(body = {}, { partial = false } = {}) {
  const out = {};
  for (const key of PERSON_FIELDS) {
    if (!(key in body)) {
      if (!partial && key !== 'living') out[key] = key === 'sex' ? 'U' : '';
      continue;
    }
    let v = body[key];
    if (key === 'living') v = v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
    else if (key === 'sex') v = ['M', 'F'].includes(v) ? v : 'U';
    else v = String(v ?? '').trim().slice(0, key === 'bio' ? 20000 : 300);
    out[key] = v;
  }
  if (!partial && !('living' in out)) out.living = 0;
  return out;
}

export function displayName(p) {
  if (!p) return '';
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
  return name || p.nickname || 'Unnamed person';
}

export function fullName(p) {
  if (!p) return '';
  let name = [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(' ').trim() || p.nickname || 'Unnamed person';
  if (p.maiden_name && p.maiden_name !== p.last_name) name += ` (born ${p.maiden_name})`;
  return name;
}

export function lifeSpan(p) {
  const b = extractYear(p.birth_date);
  const d = extractYear(p.death_date);
  if (b && d) return `${b} to ${d}`;
  if (b) return p.living ? `Born ${b}` : `b. ${b}`;
  if (d) return `d. ${d}`;
  return '';
}

// What the public (not signed in) may see about a living person.
// seesPrivate is true for signed in family members.
export function shapePerson(p, seesPrivate) {
  if (!p) return null;
  const hidden = !seesPrivate && p.living;
  const base = hidden
    ? {
        id: p.id, first_name: p.first_name, last_name: p.last_name, nickname: p.nickname, sex: p.sex,
        middle_name: '', maiden_name: '', birth_date: '', birth_place: '', death_date: '', death_place: '',
        burial_place: '', occupation: '', bio: '', living: 1, details_hidden: true, photo_doc_id: p.photo_doc_id,
      }
    : { ...p, details_hidden: false };
  base.display_name = displayName(base);
  base.full_name = fullName(base);
  base.life_span = hidden ? 'Living' : lifeSpan(base);
  base.photo_url = photoUrl(p, seesPrivate);
  delete base.created_by;
  return base;
}

function photoUrl(p, seesPrivate) {
  if (!p.photo_doc_id) return null;
  const doc = db.prepare('SELECT id, has_thumb, is_private FROM documents WHERE id = ?').get(p.photo_doc_id);
  if (!doc || !doc.has_thumb || (doc.is_private && !seesPrivate)) return null;
  return `/files/${doc.id}/thumb`;
}

export function getPerson(id) {
  return db.prepare('SELECT * FROM people WHERE id = ?').get(id);
}

export function parentsOf(id) {
  return db.prepare(`SELECT p.* FROM parent_child pc JOIN people p ON p.id = pc.parent_id WHERE pc.child_id = ?
    ORDER BY CASE p.sex WHEN 'M' THEN 0 WHEN 'F' THEN 1 ELSE 2 END`).all(id);
}

export function childrenOf(id) {
  const rows = db.prepare(`SELECT p.* FROM parent_child pc JOIN people p ON p.id = pc.child_id WHERE pc.parent_id = ?`).all(id);
  return sortByBirth(rows);
}

export function partnersOf(id) {
  return db.prepare(`
    SELECT p.*, pt.id AS partnership_id, pt.kind, pt.start_date AS union_date, pt.start_place AS union_place,
           pt.end_date AS union_end, pt.notes AS union_notes
    FROM partnerships pt
    JOIN people p ON p.id = CASE WHEN pt.person1_id = ? THEN pt.person2_id ELSE pt.person1_id END
    WHERE pt.person1_id = ? OR pt.person2_id = ?
    ORDER BY pt.start_date`).all(id, id, id);
}

export function siblingsOf(id) {
  const rows = db.prepare(`
    SELECT DISTINCT p.* FROM parent_child mine
    JOIN parent_child theirs ON theirs.parent_id = mine.parent_id AND theirs.child_id <> mine.child_id
    JOIN people p ON p.id = theirs.child_id
    WHERE mine.child_id = ?`).all(id);
  return sortByBirth(rows);
}

function sortByBirth(rows) {
  return rows.sort((a, b) => (extractYear(a.birth_date) ?? 9999) - (extractYear(b.birth_date) ?? 9999));
}

// True when `ancestorId` already appears somewhere above `personId` in the tree.
export function isAncestor(ancestorId, personId) {
  const seen = new Set();
  const stack = [personId];
  const getParents = db.prepare('SELECT parent_id FROM parent_child WHERE child_id = ?');
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const { parent_id } of getParents.all(cur)) {
      if (parent_id === ancestorId) return true;
      stack.push(parent_id);
    }
  }
  return false;
}

export function addParent(childId, parentId) {
  if (childId === parentId) throw httpError(400, 'A person cannot be their own parent.');
  if (isAncestor(childId, parentId)) throw httpError(400, 'That would make someone their own ancestor.');
  const count = db.prepare('SELECT COUNT(*) AS n FROM parent_child WHERE child_id = ?').get(childId).n;
  const exists = db.prepare('SELECT 1 FROM parent_child WHERE child_id = ? AND parent_id = ?').get(childId, parentId);
  if (exists) return;
  if (count >= 2) throw httpError(400, 'This person already has two parents listed. Remove one first.');
  db.prepare('INSERT INTO parent_child(parent_id, child_id) VALUES (?, ?)').run(parentId, childId);
}

export function addPartner(aId, bId, details = {}) {
  if (aId === bId) throw httpError(400, 'A person cannot be their own partner.');
  const [p1, p2] = aId < bId ? [aId, bId] : [bId, aId];
  db.prepare(`INSERT INTO partnerships(person1_id, person2_id, kind, start_date, start_place)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(person1_id, person2_id) DO NOTHING`)
    .run(p1, p2, details.kind || 'married', details.start_date || '', details.start_place || '');
}

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Data in the shape the family-chart library expects. meId is the signed in
// person, so each card can say how they are related to them.
export function treeData(seesPrivate, meId = null) {
  const people = db.prepare('SELECT * FROM people').all();
  const parents = new Map();
  const children = new Map();
  const spouses = new Map();
  const push = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(String(v));
  };
  for (const r of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) {
    push(parents, r.child_id, r.parent_id);
    push(children, r.parent_id, r.child_id);
  }
  for (const r of db.prepare('SELECT person1_id, person2_id FROM partnerships').all()) {
    push(spouses, r.person1_id, r.person2_id);
    push(spouses, r.person2_id, r.person1_id);
  }
  const docCounts = new Map(
    db.prepare(`SELECT dp.person_id, COUNT(*) AS n FROM document_people dp JOIN documents d ON d.id = dp.document_id
      ${seesPrivate ? '' : 'WHERE d.is_private = 0'} GROUP BY dp.person_id`).all().map((r) => [r.person_id, r.n]),
  );
  const relTo = meId ? relationsTo(meId, loadGraph()) : () => null;
  const birthYear = new Map(people.map((p) => [String(p.id), extractYear(p.birth_date) ?? 9999]));
  const byBirth = (a, b) => birthYear.get(a) - birthYear.get(b);
  return people.map((raw) => {
    const p = shapePerson(raw, seesPrivate);
    const rel = relTo(raw.id);
    return {
      id: String(p.id),
      data: {
        gender: p.sex === 'F' ? 'F' : 'M',
        sex: p.sex,
        name: p.display_name,
        first_name: p.first_name,
        last_name: p.last_name,
        life_span: p.life_span,
        avatar: p.photo_url || '',
        docs: docCounts.get(raw.id) || 0,
        me: raw.id === meId,
        rel: rel && rel !== 'you' ? rel : '',
      },
      rels: {
        parents: parents.get(raw.id) || [],
        spouses: spouses.get(raw.id) || [],
        children: (children.get(raw.id) || []).sort(byBirth),
      },
    };
  });
}
