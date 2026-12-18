// Joining two records of the same person into one. Everything linked to the
// one that goes away (parents, children, partners, papers, photos, leads, an
// account) moves to the one that stays, and empty details are filled in from it.
//
// When the two had relatives with the same names (both list a father called
// Walter Reed, say), those are joined too, so confirming one person can tidy
// up a whole branch.
import { db, getSetting, setSetting, parseJSON } from '../db.js';
import { httpError, cleanOtherNames, cleanResidences, displayName } from './people.js';
import { profile, sameRelative, compare, relativeOverlap, soundex, MAYBE } from './matching.js';
import { fold } from './places.js';

const TEXT_FIELDS = ['first_name', 'middle_name', 'last_name', 'maiden_name', 'nickname', 'sex', 'birth_date', 'birth_place',
  'death_date', 'death_place', 'burial_place', 'occupation'];

// Fill in what `keep` is missing from `extra` (a people row or the same shape).
// Nothing already filled in is changed. Returns the columns to update.
export function fillFrom(keep, extra) {
  const out = {};
  for (const k of TEXT_FIELDS) {
    const have = String(keep[k] ?? '').trim();
    const more = String(extra[k] ?? '').trim();
    if (k === 'sex') {
      if ((have === 'U' || !have) && (more === 'M' || more === 'F')) out.sex = more;
    } else if (!have && more) out[k] = more;
  }
  // Other names: everything from both, plus the other record's own name if it's different.
  const names = [...parseJSON(keep.other_names, []), ...parseJSON(extra.other_names, [])];
  const keepName = fold([keep.first_name, keep.last_name].join(' '));
  const extraName = [extra.first_name, extra.middle_name, extra.last_name].filter(Boolean).join(' ').trim();
  const known = new Set([keepName, fold([keep.first_name, keep.middle_name, keep.last_name].join(' '))]);
  if (keep.maiden_name) known.add(fold([keep.first_name, keep.maiden_name].join(' ')));
  if (extraName && !known.has(fold(extraName)) && !known.has(fold([extra.first_name, extra.last_name].join(' ')))) {
    names.push({ type: 'aka', name: extraName, date: '', note: 'From a record that was joined with this one' });
  }
  const seen = new Set();
  const merged = names.filter((n) => {
    const k = fold(n?.name);
    if (!k || seen.has(k) || k === keepName) return false;
    seen.add(k);
    return true;
  });
  const otherNames = cleanOtherNames(merged);
  if (otherNames !== cleanOtherNames(parseJSON(keep.other_names, []))) out.other_names = otherNames;
  // Places lived: everything from both.
  const homes = [...parseJSON(keep.residences, []), ...parseJSON(extra.residences, [])];
  const homeSeen = new Set();
  const homesOut = homes.filter((h) => {
    const k = `${fold(h?.place)}|${fold(h?.address)}|${fold(h?.from)}`;
    if (homeSeen.has(k)) return false;
    homeSeen.add(k);
    return true;
  });
  const residences = cleanResidences(homesOut);
  if (residences !== cleanResidences(parseJSON(keep.residences, []))) out.residences = residences;
  // Stories: keep both.
  const bio = String(keep.bio || '').trim();
  const moreBio = String(extra.bio || '').trim();
  if (moreBio && !bio.includes(moreBio)) out.bio = (bio ? `${bio}\n\n${moreBio}` : moreBio).slice(0, 20000);
  // Someone with a death date isn't living.
  if (keep.living && (extra.death_date || extra.death_place)) out.living = 0;
  return out;
}

function update(id, cols) {
  const keys = Object.keys(cols);
  if (!keys.length) return;
  db.prepare(`UPDATE people SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(...keys.map((k) => cols[k]), id);
}

const getPerson = (id) => db.prepare('SELECT * FROM people WHERE id = ?').get(id);
const parentsOf = (id) => db.prepare('SELECT parent_id AS id, kind FROM parent_child WHERE child_id = ?').all(id);
const childrenOf = (id) => db.prepare('SELECT child_id AS id, kind FROM parent_child WHERE parent_id = ?').all(id);
const partnersOf = (id) => db.prepare(`SELECT CASE WHEN person1_id = ? THEN person2_id ELSE person1_id END AS id
  FROM partnerships WHERE person1_id = ? OR person2_id = ?`).all(id, id, id);

function isAncestor(maybeAncestor, personId) {
  const seen = new Set();
  const stack = [personId];
  while (stack.length) {
    const cur = stack.pop();
    for (const p of parentsOf(cur)) {
      if (p.id === maybeAncestor) return true;
      if (!seen.has(p.id)) {
        seen.add(p.id);
        stack.push(p.id);
      }
    }
  }
  return false;
}

// Pairs of relatives (one from each) that look like the same person.
function matchingRelatives(keepId, dropId) {
  const pairs = [];
  const prof = new Map();
  const P = (id) => {
    if (!prof.has(id)) prof.set(id, profile(getPerson(id)));
    return prof.get(id);
  };
  const groups = [
    [parentsOf(keepId).map((r) => r.id), parentsOf(dropId).map((r) => r.id), 'parents'],
    [partnersOf(keepId).map((r) => r.id), partnersOf(dropId).map((r) => r.id), 'partners'],
    [childrenOf(keepId).map((r) => r.id), childrenOf(dropId).map((r) => r.id), 'children'],
  ];
  for (const [mine, theirs, key] of groups) {
    const used = new Set();
    for (const t of theirs) {
      if (mine.includes(t) || t === keepId) continue;
      const fits = mine.filter((m) => !used.has(m) && m !== dropId
        && sameRelative(P(m), P(t), { allowSurname: key === 'partners' || (key === 'parents' && P(t).sex === 'F') }));
      if (fits.length === 1) {
        used.add(fits[0]);
        pairs.push([fits[0], t]);
      }
    }
  }
  return pairs;
}

function mergeOne(keepId, dropId, report) {
  const keep = getPerson(keepId);
  const drop = getPerson(dropId);
  if (!keep || !drop || keepId === dropId) return [];
  const pairs = matchingRelatives(keepId, dropId);

  // Accounts: only one person can be someone's account.
  const keepUser = db.prepare('SELECT id FROM users WHERE person_id = ?').get(keepId);
  const dropUser = db.prepare('SELECT id FROM users WHERE person_id = ?').get(dropId);
  if (keepUser && dropUser) {
    throw httpError(400, `${displayName(keep)} and ${displayName(drop)} are each linked to a family account, so they can't be joined.`);
  }

  update(keepId, fillFrom(keep, drop));
  if (!keep.avatar_file && drop.avatar_file) update(keepId, { avatar_file: drop.avatar_file });
  if (!keep.photo_doc_id && drop.photo_doc_id) update(keepId, { photo_doc_id: drop.photo_doc_id });

  // Parents.
  for (const p of parentsOf(dropId)) {
    const kind = p.kind;
    db.prepare('DELETE FROM parent_child WHERE parent_id = ? AND child_id = ?').run(p.id, dropId);
    if (p.id === keepId || db.prepare('SELECT 1 FROM parent_child WHERE parent_id = ? AND child_id = ?').get(p.id, keepId)) continue;
    const same = parentsOf(keepId).filter((x) => x.kind === kind).length;
    const paired = pairs.some(([, t]) => t === p.id);
    if ((kind === 'birth' || kind === 'adopted') && same >= 2) {
      if (!paired) report.skipped.push(`${displayName(getPerson(p.id))} as a parent of ${displayName(keep)} (already has two)`);
      continue;
    }
    if (isAncestor(keepId, p.id)) continue;
    db.prepare('INSERT INTO parent_child(parent_id, child_id, kind) VALUES (?, ?, ?)').run(p.id, keepId, kind);
  }
  // Children.
  for (const c of db.prepare('SELECT * FROM parent_child WHERE parent_id = ?').all(dropId)) {
    db.prepare('DELETE FROM parent_child WHERE parent_id = ? AND child_id = ?').run(dropId, c.child_id);
    if (c.child_id === keepId || db.prepare('SELECT 1 FROM parent_child WHERE parent_id = ? AND child_id = ?').get(keepId, c.child_id)) continue;
    if (isAncestor(c.child_id, keepId)) continue;
    db.prepare('INSERT INTO parent_child(parent_id, child_id, kind, guess, guess_note) VALUES (?, ?, ?, ?, ?)')
      .run(keepId, c.child_id, c.kind, c.guess, c.guess_note);
  }
  // Partners.
  for (const row of db.prepare('SELECT * FROM partnerships WHERE person1_id = ? OR person2_id = ?').all(dropId, dropId)) {
    db.prepare('DELETE FROM partnerships WHERE id = ?').run(row.id);
    const other = row.person1_id === dropId ? row.person2_id : row.person1_id;
    if (other === keepId) continue;
    const [p1, p2] = keepId < other ? [keepId, other] : [other, keepId];
    db.prepare(`INSERT INTO partnerships(person1_id, person2_id, kind, start_date, start_place, end_date, end_reason, notes, guess, guess_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(person1_id, person2_id) DO NOTHING`)
      .run(p1, p2, row.kind, row.start_date, row.start_place, row.end_date, row.end_reason, row.notes, row.guess, row.guess_note);
  }
  // Papers, photos and leads.
  db.prepare('INSERT OR IGNORE INTO document_people(document_id, person_id) SELECT document_id, ? FROM document_people WHERE person_id = ?').run(keepId, dropId);
  db.prepare('UPDATE OR IGNORE leads SET person_id = ? WHERE person_id = ?').run(keepId, dropId);
  db.prepare("UPDATE jobs SET target_id = ? WHERE kind = 'research' AND target_id = ?").run(keepId, dropId);
  // The account, the tree's starting person, and where they came from.
  if (dropUser) db.prepare('UPDATE users SET person_id = ? WHERE id = ?').run(keepId, dropUser.id);
  if (Number(getSetting('root_person_id', '0')) === dropId) setSetting('root_person_id', String(keepId));
  db.prepare('UPDATE OR IGNORE import_sources SET person_id = ? WHERE person_id = ?').run(keepId, dropId);
  db.prepare('UPDATE OR IGNORE merge_suggestions SET person_id = ? WHERE person_id = ?').run(keepId, dropId);
  db.prepare('UPDATE OR IGNORE merge_suggestions SET other_id = ? WHERE other_id = ?').run(keepId, dropId);
  db.prepare('DELETE FROM merge_suggestions WHERE person_id = other_id').run();
  db.prepare('DELETE FROM people WHERE id = ?').run(dropId);
  report.merged.push({ kept: keepId, removed: dropId, name: displayName(getPerson(keepId)) });
  return pairs;
}

// Join `dropId` into `keepId`. Returns { merged: [...], skipped: [...] }.
export function mergePeople(keepId, dropId, { cascade = true } = {}) {
  if (keepId === dropId) throw httpError(400, 'That is the same person.');
  if (!getPerson(keepId) || !getPerson(dropId)) throw httpError(404, 'One of those people is not on the tree any more.');
  const report = { merged: [], skipped: [] };
  db.transaction(() => {
    const queue = [[keepId, dropId]];
    const done = new Set();
    while (queue.length && report.merged.length < 200) {
      const [k, d] = queue.shift();
      if (done.has(d) || done.has(k) || !getPerson(k) || !getPerson(d)) continue;
      // Relatives that each have their own family account stay as they are.
      if (k !== keepId && db.prepare('SELECT COUNT(*) AS n FROM users WHERE person_id IN (?, ?)').get(k, d).n === 2) {
        report.skipped.push(`${displayName(getPerson(d))} (both records have a family account)`);
        continue;
      }
      const pairs = mergeOne(k, d, report);
      done.add(d);
      if (cascade) queue.push(...pairs);
    }
  })();
  return report;
}

// Look over the whole tree for people who might be on it twice (added by hand
// and from a file, say) and put them on the "might be the same person" list.
// Pairs someone already said aren't the same are left alone.
export function findDoubles() {
  const rows = db.prepare('SELECT * FROM people').all();
  const prof = new Map(rows.map((p) => [p.id, profile(p)]));
  const rel = new Map(rows.map((p) => [p.id, { parents: [], partners: [], children: [] }]));
  for (const l of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) {
    rel.get(l.child_id)?.parents.push(l.parent_id);
    rel.get(l.parent_id)?.children.push(l.child_id);
  }
  for (const l of db.prepare('SELECT person1_id, person2_id FROM partnerships').all()) {
    rel.get(l.person1_id)?.partners.push(l.person2_id);
    rel.get(l.person2_id)?.partners.push(l.person1_id);
  }
  const relProf = (id) => {
    const r = rel.get(id);
    return { parents: r.parents.map((y) => prof.get(y)), partners: r.partners.map((y) => prof.get(y)), children: r.children.map((y) => prof.get(y)) };
  };
  const accounts = new Set(db.prepare('SELECT person_id FROM users WHERE person_id IS NOT NULL').all().map((r) => r.person_id));
  const buckets = new Map();
  for (const [id, p] of prof) {
    if (!p.first) continue;
    for (const s of p.surnames) {
      const k = soundex(s);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(id);
    }
  }
  const seen = new Set();
  const hasPair = db.prepare('SELECT 1 FROM merge_suggestions WHERE (person_id = ? AND other_id = ?) OR (person_id = ? AND other_id = ?)');
  const suggest = db.prepare("INSERT OR IGNORE INTO merge_suggestions(person_id, other_id, score, reasons, source) VALUES (?, ?, ?, ?, 'Tree check')");
  let added = 0;
  db.transaction(() => {
    for (const ids of buckets.values()) {
      if (ids.length > 3000) continue;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          // The newer record is the one to fold in.
          const [a, b] = ids[i] < ids[j] ? [ids[i], ids[j]] : [ids[j], ids[i]];
          const key = `${a}-${b}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const ra = rel.get(a);
          if (ra.parents.includes(b) || ra.children.includes(b) || ra.partners.includes(b)) continue;
          if (accounts.has(a) && accounts.has(b)) continue;
          const c = compare(prof.get(a), prof.get(b));
          if (c.conflict) continue;
          const ov = relativeOverlap(relProf(a), relProf(b));
          const score = c.score + ov.n * 2;
          if (score < MAYBE || hasPair.get(b, a, a, b)) continue;
          suggest.run(b, a, score, JSON.stringify([...c.reasons, ...ov.reasons]));
          added++;
        }
      }
    }
  })();
  return { added };
}
