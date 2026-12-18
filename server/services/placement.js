// Puts a family member on the tree: starting from a relative who is already
// there, walk one step at a time (their child, their parent, their brother or
// sister, their husband or wife) until we reach the person signing up.
// Anyone missing along the way gets added.
import { db, getSetting, setSetting } from '../db.js';
import {
  cleanPersonInput, getPerson, parentsOf, addParent, addPartner, httpError, displayName, couldBeLiving,
} from './people.js';

export const STEP_RELATIONS = ['child', 'parent', 'sibling', 'partner'];

const RELATION_WORD = { child: 'child', parent: 'parent', sibling: 'brother or sister', partner: 'husband, wife or partner' };

export function insertPerson(data, userId) {
  const row = { ...data, created_by: userId || null };
  const cols = Object.keys(row);
  const info = db.prepare(`INSERT INTO people (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map((c) => row[c]));
  const id = Number(info.lastInsertRowid);
  if (!getSetting('root_person_id')) setSetting('root_person_id', id);
  return id;
}

function isPartner(a, b) {
  const [p1, p2] = a < b ? [a, b] : [b, a];
  return !!db.prepare('SELECT 1 FROM partnerships WHERE person1_id = ? AND person2_id = ?').get(p1, p2);
}

// Is `otherId` already listed as `relation` of `personId`?
export function alreadyRelated(personId, relation, otherId) {
  if (relation === 'child') return !!db.prepare('SELECT 1 FROM parent_child WHERE parent_id = ? AND child_id = ?').get(personId, otherId);
  if (relation === 'parent') return !!db.prepare('SELECT 1 FROM parent_child WHERE parent_id = ? AND child_id = ?').get(otherId, personId);
  if (relation === 'partner') return isPartner(personId, otherId);
  if (relation === 'sibling') {
    return !!db.prepare(`SELECT 1 FROM parent_child a JOIN parent_child b ON a.parent_id = b.parent_id
      WHERE a.child_id = ? AND b.child_id = ?`).get(personId, otherId);
  }
  return false;
}

// Links a brand new person to `personId` as their `relation`.
export function connectNew(personId, relation, newId, { otherParentId, userId } = {}) {
  const person = getPerson(personId);
  if (relation === 'child') {
    addParent(newId, personId);
    if (otherParentId) {
      if (!isPartner(personId, otherParentId)) throw httpError(400, 'The other parent has to be their husband, wife or partner.');
      addParent(newId, otherParentId);
    }
  } else if (relation === 'parent') {
    const count = db.prepare("SELECT COUNT(*) AS n FROM parent_child WHERE child_id = ? AND kind = 'birth'").get(personId).n;
    if (count >= 2) {
      throw httpError(400, `${displayName(person)} already has two parents on the tree. Pick one of them instead of adding someone new.`);
    }
    addParent(personId, newId);
  } else if (relation === 'partner') {
    addPartner(personId, newId, { kind: 'married' });
  } else if (relation === 'sibling') {
    let parents = parentsOf(personId).map((p) => p.id);
    if (!parents.length) {
      // Brothers and sisters are joined through a parent, so add a placeholder
      // parent the family can fill in later.
      const placeholder = insertPerson(cleanPersonInput({ first_name: 'Unknown', last_name: person.last_name, living: false }), userId);
      addParent(personId, placeholder);
      parents = [placeholder];
    }
    for (const parentId of parents) addParent(newId, parentId);
  } else {
    throw httpError(400, 'Unknown relationship.');
  }
}

/*
  body = {
    anchor_id: id of the relative already on the tree (null only if the tree is empty),
    steps: [{ relation, person_id? , person?: {...fields}, other_parent_id? }, ...]
  }
  The last step is the person signing up: either someone already on the tree
  (they claim that person) or new details.
*/
export function placeUser(user, body = {}) {
  if (user.person_id && getPerson(user.person_id)) {
    throw httpError(400, 'You are already on the tree. Ask an editor if it is the wrong spot.');
  }
  const steps = Array.isArray(body.steps) ? body.steps : [];
  if (!steps.length) throw httpError(400, 'Nothing to add.');
  if (steps.length > 8) throw httpError(400, 'That is a lot of steps. Try starting from a closer relative.');
  const peopleCount = db.prepare('SELECT COUNT(*) AS n FROM people').get().n;
  const anchorId = body.anchor_id ? Number(body.anchor_id) : null;
  if (!anchorId && (peopleCount > 0 || steps.length !== 1)) {
    throw httpError(400, 'Pick someone on the tree that you are related to.');
  }
  if (anchorId && !getPerson(anchorId)) throw httpError(404, 'That relative was not found.');

  return db.transaction(() => {
    let cur = anchorId;
    const created = [];
    let meId = null;
    steps.forEach((step, i) => {
      const last = i === steps.length - 1;
      const relation = step?.relation;
      if (cur && !STEP_RELATIONS.includes(relation)) throw httpError(400, 'Unknown relationship.');
      let id;
      if (step.person_id) {
        id = Number(step.person_id);
        const p = getPerson(id);
        if (!p) throw httpError(404, 'One of the people you picked was not found.');
        if (cur && !alreadyRelated(cur, relation, id)) {
          throw httpError(400, `${displayName(p)} is not listed as ${displayName(getPerson(cur))}'s ${RELATION_WORD[relation]}.`);
        }
        if (last) {
          if (!couldBeLiving(p)) throw httpError(400, `${displayName(p)} has a date or place of death on the tree, so you cannot sign in as them. Ask a family editor to check their details.`);
          const owner = db.prepare('SELECT id FROM users WHERE person_id = ?').get(id);
          if (owner && owner.id !== user.id) throw httpError(409, `Someone else already signed in as ${displayName(p)}.`);
        }
      } else {
        const data = cleanPersonInput(step.person || {});
        if (!data.first_name && !data.last_name && !data.nickname) {
          throw httpError(400, last ? 'Please enter your name.' : 'Please give everyone a name, or pick someone who is already on the tree.');
        }
        if (last) data.living = 1;
        id = insertPerson(data, user.id);
        created.push(id);
        if (cur) connectNew(cur, relation, id, { otherParentId: step.other_parent_id ? Number(step.other_parent_id) : null, userId: user.id });
      }
      cur = id;
      if (last) meId = id;
    });
    db.prepare('UPDATE users SET person_id = ? WHERE id = ?').run(meId, user.id);
    markLiving(meId);
    return { person_id: meId, created };
  })();
}

export function claimPerson(user, personId) {
  const p = getPerson(personId);
  if (!p) throw httpError(404, 'That person was not found.');
  if (user.person_id && user.person_id !== personId && getPerson(user.person_id)) {
    throw httpError(400, 'You are already on the tree as someone else.');
  }
  if (!couldBeLiving(p) && user.role !== 'editor') {
    throw httpError(400, `${displayName(p)} has a date or place of death on the tree, so you cannot sign in as them. Ask a family editor to check their details.`);
  }
  const owner = db.prepare('SELECT id FROM users WHERE person_id = ?').get(personId);
  if (owner && owner.id !== user.id) {
    throw httpError(409, `Someone else already signed in as ${displayName(p)}. If that wasn't you, a family editor can unlink it in Settings, under Family accounts.`);
  }
  db.prepare('UPDATE users SET person_id = ? WHERE id = ?').run(personId, user.id);
  if (couldBeLiving(p)) markLiving(personId);
}

// Someone signing in as a person is clearly still living. Fixes people marked
// as passed away by mistake, so their private details stay private.
export function markLiving(personId) {
  db.prepare('UPDATE people SET living = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND living = 0').run(personId);
}
