import { db, extractYear, parseJSON } from '../db.js';
import { loadGraph, relationsTo } from './kinship.js';

export const PERSON_FIELDS = [
  'first_name', 'middle_name', 'last_name', 'maiden_name', 'nickname', 'sex',
  'birth_date', 'birth_place', 'death_date', 'death_place', 'burial_place',
  'occupation', 'living', 'bio', 'other_names', 'residences',
];
const LIST_FIELDS = ['other_names', 'residences'];

// Other names someone went by: name changes, married names and so on.
export const NAME_TYPES = {
  birth: 'Birth name',
  married: 'Married name',
  changed: 'Changed name',
  immigration: 'Name before coming over',
  nickname: 'Nickname',
  aka: 'Also known as',
  religious: 'Religious name',
  other: 'Other name',
};

// How two people were together, and how it ended.
export const PARTNER_KINDS = {
  married: 'Married',
  partner: 'Together, not married',
  coparents: 'Had children together',
  engaged: 'Engaged',
  unknown: 'Not sure',
};
export const END_REASONS = {
  '': 'Still together',
  divorced: 'Divorced',
  separated: 'Separated',
  death: 'Until one of them died',
  annulled: 'Annulled',
  ended: 'Ended',
};

// How a parent and child are related. Birth and adopted count as family by blood
// when working out cousins and so on; the others are shown as step, foster and so on.
export const PARENT_KINDS = {
  birth: 'Birth',
  adopted: 'Adopted',
  step: 'Step',
  foster: 'Foster',
  guardian: 'Raised by',
};
export const FAMILY_LINKS = "('birth', 'adopted')";

export function cleanOtherNames(value) {
  const list = typeof value === 'string' ? parseJSON(value, []) : value;
  if (!Array.isArray(list)) return '[]';
  const clean = list.slice(0, 20).map((x) => ({
    type: NAME_TYPES[x?.type] ? x.type : 'other',
    name: String(x?.name ?? '').trim().slice(0, 200),
    date: String(x?.date ?? '').trim().slice(0, 100),
    note: String(x?.note ?? '').trim().slice(0, 300),
  })).filter((x) => x.name);
  return JSON.stringify(clean);
}

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

// { guess, guess_note } from a form. Missing keys are left out so they don't change.
// Places someone lived: { place, address, from, to, note }. place is the town
// or area, address is the street address if anyone knows it, and note is
// anything else, like "on a ranch outside town".
export function cleanResidences(value) {
  const list = typeof value === 'string' ? parseJSON(value, []) : value;
  if (!Array.isArray(list)) return '[]';
  const clean = list.slice(0, 40).map((x) => ({
    place: String(x?.place ?? '').trim().slice(0, 300),
    address: String(x?.address ?? '').trim().slice(0, 300),
    from: String(x?.from ?? '').trim().slice(0, 100),
    to: String(x?.to ?? '').trim().slice(0, 100),
    note: String(x?.note ?? '').trim().slice(0, 1000),
  })).filter((x) => x.place || x.address || x.note);
  return JSON.stringify(clean);
}

export function cleanGuess(body = {}) {
  const out = {};
  if ('guess' in body) out.guess = truthy(body.guess) ? 1 : 0;
  if ('guess_note' in body) out.guess_note = String(body.guess_note ?? '').trim().slice(0, 2000);
  if (out.guess === 0) out.guess_note = '';
  return out;
}

export function cleanPartnership(body = {}) {
  const out = cleanGuess(body);
  if ('kind' in body) out.kind = PARTNER_KINDS[body.kind] ? body.kind : 'married';
  if ('end_reason' in body) out.end_reason = body.end_reason in END_REASONS ? String(body.end_reason) : '';
  for (const k of ['start_date', 'start_place', 'end_date', 'notes']) {
    if (k in body) out[k] = String(body[k] ?? '').trim().slice(0, k === 'notes' ? 2000 : 300);
  }
  if (out.kind === 'coparents') {
    out.start_date = '';
    out.start_place = '';
  }
  if (out.end_reason === '') out.end_date = '';
  return out;
}

export function cleanPersonInput(body = {}, { partial = false } = {}) {
  const out = {};
  for (const key of PERSON_FIELDS) {
    if (!(key in body)) {
      if (!partial && key !== 'living') out[key] = key === 'sex' ? 'U' : LIST_FIELDS.includes(key) ? '[]' : '';
      continue;
    }
    let v = body[key];
    if (key === 'living') v = v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
    else if (key === 'other_names') v = cleanOtherNames(v);
    else if (key === 'residences') v = cleanResidences(v);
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
        other_names: [], residences: [],
      }
    : { ...p, details_hidden: false, other_names: parseJSON(p.other_names, []), residences: parseJSON(p.residences, []) };
  base.display_name = displayName(base);
  base.full_name = fullName(base);
  base.life_span = hidden ? 'Living' : lifeSpan(base);
  base.photo_url = photoUrl(p, seesPrivate);
  base.has_own_photo = !!p.avatar_file;
  delete base.created_by;
  delete base.avatar_file;
  return base;
}

// Living, or nothing says they died: no death date or place, no burial, and
// not born too long ago. Used so someone marked as passed away by mistake can
// still find and sign in as themselves.
export function couldBeLiving(p) {
  if (!p) return false;
  if (p.living) return true;
  if (p.death_date || p.death_place || p.burial_place) return false;
  const born = extractYear(p.birth_date);
  return !born || born > new Date().getFullYear() - 110;
}

// Marked as passed away, but born recently enough and with nothing saying
// they died. Worth asking an editor about.
export function looksLiving(p) {
  if (!p || p.living || p.death_date || p.death_place || p.burial_place) return false;
  const born = extractYear(p.birth_date);
  return !!born && born > new Date().getFullYear() - 90;
}

export function photoUrl(p, seesPrivate) {
  // Living people's faces are only shown to signed in family.
  if (p.avatar_file) return p.living && !seesPrivate ? null : `/files/avatar/${p.avatar_file}`;
  if (!p.photo_doc_id) return null;
  const doc = db.prepare('SELECT id, has_thumb, is_private FROM documents WHERE id = ?').get(p.photo_doc_id);
  if (!doc || !doc.has_thumb || (doc.is_private && !seesPrivate)) return null;
  return `/files/${doc.id}/thumb`;
}

export function getPerson(id) {
  return db.prepare('SELECT * FROM people WHERE id = ?').get(id);
}

export function parentsOf(id) {
  return db.prepare(`SELECT p.*, pc.kind AS link_kind, pc.guess AS link_guess, pc.guess_note AS link_guess_note
    FROM parent_child pc JOIN people p ON p.id = pc.parent_id WHERE pc.child_id = ?
    ORDER BY CASE pc.kind WHEN 'birth' THEN 0 WHEN 'adopted' THEN 1 ELSE 2 END, CASE p.sex WHEN 'M' THEN 0 WHEN 'F' THEN 1 ELSE 2 END`).all(id);
}

export function childrenOf(id) {
  const rows = db.prepare(`SELECT p.*, pc.kind AS link_kind, pc.guess AS link_guess, pc.guess_note AS link_guess_note
    FROM parent_child pc JOIN people p ON p.id = pc.child_id WHERE pc.parent_id = ?`).all(id);
  return sortByBirth(rows);
}

export function partnersOf(id) {
  const rows = db.prepare(`
    SELECT p.*, pt.id AS partnership_id, pt.kind, pt.start_date AS union_date, pt.start_place AS union_place,
           pt.end_date AS union_end, pt.end_reason AS union_end_reason, pt.notes AS union_notes,
           pt.guess AS link_guess, pt.guess_note AS link_guess_note
    FROM partnerships pt
    JOIN people p ON p.id = CASE WHEN pt.person1_id = ? THEN pt.person2_id ELSE pt.person1_id END
    WHERE pt.person1_id = ? OR pt.person2_id = ?`).all(id, id, id);
  // Oldest first. Couples with no date go after the dated ones, ordered by birth.
  const year = (r) => extractYear(r.union_date) ?? extractYear(r.union_end) ?? 9999;
  return rows.sort((a, b) => year(a) - year(b) || (extractYear(a.birth_date) ?? 9999) - (extractYear(b.birth_date) ?? 9999));
}

export function siblingsOf(id) {
  // A brother or sister is a guess only if every parent they share comes through a guessed link.
  const rows = db.prepare(`
    SELECT p.*, MIN(MAX(mine.guess, theirs.guess)) AS link_guess FROM parent_child mine
    JOIN parent_child theirs ON theirs.parent_id = mine.parent_id AND theirs.child_id <> mine.child_id
      AND theirs.kind IN ${FAMILY_LINKS}
    JOIN people p ON p.id = theirs.child_id
    WHERE mine.child_id = ? AND mine.kind IN ${FAMILY_LINKS}
    GROUP BY p.id`).all(id);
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

// kind is birth, adopted, step, foster or guardian. Leave it out to keep an
// existing link as it is (new links default to birth). guess is
// { guess, guess_note } when someone isn't sure about this link.
export function addParent(childId, parentId, kind = null, guess = null) {
  if (childId === parentId) throw httpError(400, 'A person cannot be their own parent.');
  if (isAncestor(childId, parentId)) throw httpError(400, 'That would make someone their own ancestor.');
  const want = PARENT_KINDS[kind] ? kind : null;
  const exists = db.prepare('SELECT kind FROM parent_child WHERE child_id = ? AND parent_id = ?').get(childId, parentId);
  const g = cleanGuess(guess || {});
  if (exists) {
    if (want && want !== exists.kind) setParentKind(childId, parentId, want);
    if ('guess' in g) setParentGuess(childId, parentId, g);
    return;
  }
  const newKind = want || 'birth';
  checkParentRoom(childId, newKind, null, parentId);
  db.prepare('INSERT INTO parent_child(parent_id, child_id, kind, guess, guess_note) VALUES (?, ?, ?, ?, ?)')
    .run(parentId, childId, newKind, g.guess || 0, g.guess_note || '');
}

export function setParentGuess(childId, parentId, body) {
  const g = cleanGuess(body);
  const cols = Object.keys(g);
  if (!cols.length) return;
  db.prepare(`UPDATE parent_child SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE child_id = ? AND parent_id = ?`)
    .run(...cols.map((c) => g[c]), childId, parentId);
}

// newParentId is who is being added, so the message can name everyone.
function checkParentRoom(childId, kind, ignoreParentId = null, newParentId = null) {
  const rows = db.prepare('SELECT parent_id, kind FROM parent_child WHERE child_id = ?').all(childId)
    .filter((r) => r.parent_id !== ignoreParentId);
  const same = rows.filter((r) => r.kind === kind);
  if ((kind === 'birth' || kind === 'adopted') && same.length >= 2) {
    const name = (id) => displayName(getPerson(id));
    const listed = same.map((r) => name(r.parent_id)).join(' and ');
    const word = kind === 'birth' ? 'birth parents' : 'adoptive parents';
    let msg = `${name(childId)} already has two ${word} listed: ${listed}.`;
    if (newParentId) {
      const isTheirChild = db.prepare('SELECT 1 FROM parent_child WHERE parent_id = ? AND child_id = ?').get(childId, newParentId);
      // The usual mix up: picking "Child" when they meant "Parent".
      msg += ` So ${name(newParentId)} can't be added as their ${kind === 'birth' ? 'birth ' : ''}parent too.`;
      if (!isTheirChild) msg += ` If you meant it the other way round, pick "Parent" instead of "Child". Otherwise remove one first, or pick step, foster or guardian.`;
    } else msg += ' Remove one first, or pick step, foster or guardian.';
    throw httpError(400, msg);
  }
  if (same >= 4 || rows.length >= 8) throw httpError(400, 'This person already has a lot of parents listed. Remove one first.');
}

// How many birth or adoptive parents someone has listed.
function mainParentCount(childId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM parent_child WHERE child_id = ? AND kind IN ${FAMILY_LINKS}`).get(childId).n;
}

// Could `candidateId` be the parent someone forgot to link for `childId`?
function couldBeParent(childId, candidateId) {
  if (childId === candidateId) return false;
  if (db.prepare('SELECT 1 FROM parent_child WHERE child_id = ? AND parent_id = ?').get(childId, candidateId)) return false;
  if (db.prepare('SELECT 1 FROM parent_hint_skips WHERE child_id = ? AND parent_id = ?').get(childId, candidateId)) return false;
  if (mainParentCount(childId) >= 2) return false;
  return !isAncestor(childId, candidateId);
}

// A parent's partner who isn't linked to the kids yet is very often the other
// parent nobody added. `missing` is for this person: "Is X your other parent?".
// `kids` groups a partner with this person's kids (or the partner's kids with
// this person) that could use the link, so they can all be added in one go.
export function parentHints(personId) {
  const mainKids = (id) => db.prepare(`SELECT child_id FROM parent_child WHERE parent_id = ? AND kind IN ${FAMILY_LINKS}`)
    .all(id).map((r) => r.child_id);
  const partnerIds = (id) => db.prepare(`SELECT CASE WHEN person1_id = ? THEN person2_id ELSE person1_id END AS id, kind, end_reason
    FROM partnerships WHERE person1_id = ? OR person2_id = ?`).all(id, id, id);
  const missing = [];
  const seen = new Set();
  for (const parent of db.prepare(`SELECT parent_id FROM parent_child WHERE child_id = ? AND kind IN ${FAMILY_LINKS}`).all(personId)) {
    for (const partner of partnerIds(parent.parent_id)) {
      if (seen.has(partner.id) || !couldBeParent(personId, partner.id)) continue;
      seen.add(partner.id);
      missing.push({ id: partner.id, via_id: parent.parent_id, ex: !!partner.end_reason, kind: partner.kind, end: partner.end_reason || '' });
    }
  }
  const kids = [];
  for (const partner of partnerIds(personId)) {
    const mine = mainKids(personId).filter((c) => couldBeParent(c, partner.id));
    if (mine.length) kids.push({ parent_id: personId, partner_id: partner.id, child_ids: mine, ex: !!partner.end_reason });
    const theirs = mainKids(partner.id).filter((c) => couldBeParent(c, personId));
    if (theirs.length) kids.push({ parent_id: partner.id, partner_id: personId, child_ids: theirs, ex: !!partner.end_reason });
  }
  return { missing, kids };
}

export function skipParentHint(childId, parentId) {
  db.prepare('INSERT OR IGNORE INTO parent_hint_skips(child_id, parent_id) VALUES (?, ?)').run(childId, parentId);
}

export function setParentKind(childId, parentId, kind) {
  if (!PARENT_KINDS[kind]) throw httpError(400, 'Unknown kind of parent.');
  const row = db.prepare('SELECT kind FROM parent_child WHERE child_id = ? AND parent_id = ?').get(childId, parentId);
  if (!row) throw httpError(404, 'Those two are not linked as parent and child.');
  if (row.kind === kind) return;
  checkParentRoom(childId, kind, parentId);
  db.prepare('UPDATE parent_child SET kind = ? WHERE child_id = ? AND parent_id = ?').run(kind, childId, parentId);
}

export function addPartner(aId, bId, details = {}) {
  if (aId === bId) throw httpError(400, 'A person cannot be their own partner.');
  const [p1, p2] = aId < bId ? [aId, bId] : [bId, aId];
  const d = cleanPartnership({ kind: 'married', ...details });
  db.prepare(`INSERT INTO partnerships(person1_id, person2_id, kind, start_date, start_place, end_date, end_reason, notes, guess, guess_note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(person1_id, person2_id) DO NOTHING`)
    .run(p1, p2, d.kind, d.start_date || '', d.start_place || '', d.end_date || '', d.end_reason || '', d.notes || '',
      d.guess || 0, d.guess_note || '');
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
  // Links someone marked as a guess, so the tree can draw them dashed with a "?".
  const guessParents = new Map();
  const guessSpouses = new Map();
  // Couples who split up (not counting when one of them died), drawn lighter.
  const exSpouses = new Map();
  const push = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(String(v));
  };
  // The tree can only draw two parents per person. Adoptive parents come first,
  // then birth parents, then step, foster and guardians. The person page lists them all.
  const links = new Map();
  for (const r of db.prepare('SELECT parent_id, child_id, kind, guess FROM parent_child').all()) {
    if (r.guess) push(guessParents, r.child_id, r.parent_id);
    if (!links.has(r.child_id)) links.set(r.child_id, []);
    links.get(r.child_id).push(r);
  }
  for (const [childId, list] of links) {
    // Fill both slots in that order, so one adoptive parent plus one birth parent both show.
    const ordered = ['adopted', 'birth', 'step', 'foster', 'guardian'].flatMap((k) => list.filter((r) => (r.kind || 'birth') === k));
    for (const r of ordered.slice(0, 2)) {
      push(parents, childId, r.parent_id);
      push(children, r.parent_id, childId);
    }
  }
  for (const r of db.prepare('SELECT person1_id, person2_id, guess, end_reason FROM partnerships').all()) {
    push(spouses, r.person1_id, r.person2_id);
    push(spouses, r.person2_id, r.person1_id);
    if (['divorced', 'separated', 'annulled', 'ended'].includes(r.end_reason)) {
      push(exSpouses, r.person1_id, r.person2_id);
      push(exSpouses, r.person2_id, r.person1_id);
    }
    if (r.guess) {
      push(guessSpouses, r.person1_id, r.person2_id);
      push(guessSpouses, r.person2_id, r.person1_id);
    }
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
        guess_parents: guessParents.get(raw.id) || [],
        guess_spouses: guessSpouses.get(raw.id) || [],
        ex_spouses: exSpouses.get(raw.id) || [],
        // Only when their dates may be shown (living people's are hidden from visitors).
        birth_year: p.details_hidden ? null : extractYear(raw.birth_date),
      },
      rels: {
        parents: parents.get(raw.id) || [],
        spouses: spouses.get(raw.id) || [],
        children: (children.get(raw.id) || []).sort(byBirth),
      },
    };
  });
}
