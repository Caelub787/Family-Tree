// GEDCOM is the standard file format that Ancestry, FamilySearch, MyHeritage and
// most family tree programs can import and export.
import { db } from '../db.js';
import { addParent, addPartner, displayName } from './people.js';
import { profile, compare, relativeOverlap, sameRelative, soundex, SURE, MAYBE } from './matching.js';
import { fillFrom } from './merge.js';
import { fold } from './places.js';

function parseLines(text) {
  const root = { children: [] };
  const stack = [{ level: -1, node: root }];
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n|\r/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?:\s(.*))?$/);
    if (!m) continue;
    const level = Number(m[1]);
    const node = { xref: m[2] || null, tag: m[3].toUpperCase(), value: m[4] ?? '', children: [] };
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (node.tag === 'CONC') {
      parent.value += node.value;
      continue;
    }
    if (node.tag === 'CONT') {
      parent.value += `\n${node.value}`;
      continue;
    }
    parent.children.push(node);
    stack.push({ level, node });
  }
  return root.children;
}

const child = (node, tag) => node.children.find((c) => c.tag === tag);
const value = (node, ...path) => {
  let cur = node;
  for (const tag of path) {
    cur = cur && child(cur, tag);
    if (!cur) return '';
  }
  return (cur.value || '').trim();
};

// The record for one person in a GEDCOM file, as people table columns, plus
// how they are linked to their parents' families (birth, adopted, foster...).
function personFromIndi(r, notes) {
  const nameNode = child(r, 'NAME');
  const full = nameNode?.value || '';
  let surname = value(r, 'NAME', 'SURN') || (full.match(/\/([^/]*)\//)?.[1] ?? '');
  let given = value(r, 'NAME', 'GIVN') || full.replace(/\/[^/]*\//, '').trim();
  surname = surname.trim();
  given = given.replace(/\s+/g, ' ').trim();
  // Programs store maiden and married names in a few different ways, so look for all of them.
  const names = r.children.filter((c) => c.tag === 'NAME');
  const surnameOf = (n) => (value(n, 'SURN') || (n.value.match(/\/([^/]*)\//)?.[1] ?? '')).trim();
  const typeOf = (n) => value(n, 'TYPE').toLowerCase();
  const birthName = names.slice(1).find((n) => ['birth', 'maiden'].includes(typeOf(n)));
  const marriedName = names.slice(1).find((n) => typeOf(n) === 'married');
  const marriedSurname = (marriedName && surnameOf(marriedName)) || value(r, 'NAME', '_MARNM').replace(/\//g, '').trim();
  let maiden = '';
  if (birthName) maiden = surnameOf(birthName);
  else if (marriedSurname && marriedSurname !== surname) {
    maiden = surname;
    surname = marriedSurname;
  }
  if (maiden === surname) maiden = '';
  // Every other name they went by, kept as a list of name changes.
  const plain = (n) => n.value.replace(/\//g, ' ').replace(/\s+/g, ' ').trim();
  const other = [];
  for (const n of names.slice(1)) {
    if (n === birthName && maiden) continue;
    const t = typeOf(n);
    const type = { birth: 'birth', maiden: 'birth', married: 'married', aka: 'aka', immigrant: 'immigration', religious: 'religious', nickname: 'nickname' }[t] || 'other';
    if (plain(n)) other.push({ type, name: plain(n), date: value(n, 'DATE'), note: '' });
  }
  const famc = [];
  for (const fc of r.children.filter((c) => c.tag === 'FAMC')) {
    const kind = { adopted: 'adopted', foster: 'foster', birth: 'birth', step: 'step' }[value(fc, 'PEDI').toLowerCase()];
    famc.push({ fam: fc.value, kind });
  }
  // Places they lived (RESI), with the street address when there is one.
  const homes = [];
  for (const rn of r.children.filter((c) => c.tag === 'RESI')) {
    const addr = child(rn, 'ADDR');
    const addrText = addr
      ? [addr.value, ...['ADR1', 'ADR2', 'CITY', 'STAE', 'POST', 'CTRY'].map((t) => value(addr, t))].filter(Boolean).join(', ')
      : '';
    const place = value(rn, 'PLAC');
    const note = [rn.value, value(rn, 'NOTE')].filter(Boolean).join(' ');
    if (!place && !addrText && !note) continue;
    const date = value(rn, 'DATE');
    const range = date.match(/^FROM\s+(.+?)(?:\s+TO\s+(.+))?$/i) || date.match(/^BET\s+(.+?)\s+AND\s+(.+)$/i);
    const to = date.match(/^TO\s+(.+)$/i);
    homes.push({
      place: place.slice(0, 300),
      address: addrText.slice(0, 300),
      from: range ? range[1] : to ? '' : date,
      to: range ? range[2] || '' : to ? to[1] : '',
      note: note.slice(0, 1000),
    });
  }
  const [first, ...middle] = given.split(' ');
  const sex = ['M', 'F'].includes(value(r, 'SEX').toUpperCase()) ? value(r, 'SEX').toUpperCase() : 'U';
  const hasDeath = !!child(r, 'DEAT');
  const noteText = r.children.filter((c) => c.tag === 'NOTE')
    .map((c) => (notes.has(c.value) ? notes.get(c.value) : c.value)).filter(Boolean).join('\n\n');
  const birthYear = Number((value(r, 'BIRT', 'DATE').match(/\b(\d{4})\b/) || [])[1]);
  const living = !hasDeath && birthYear && birthYear > new Date().getFullYear() - 100 ? 1 : 0;
  // Ids some programs give each person that stay the same across files.
  const uids = ['_UID', '_FSFTID', 'RFN'].map((t) => value(r, t)).filter((v) => v && v.length >= 6).map((v) => v.toUpperCase());
  return {
    data: {
      first_name: first || '',
      middle_name: middle.join(' '),
      last_name: surname,
      maiden_name: maiden,
      nickname: value(r, 'NAME', 'NICK') || value(r, 'NICK'),
      sex,
      birth_date: value(r, 'BIRT', 'DATE'),
      birth_place: value(r, 'BIRT', 'PLAC'),
      death_date: value(r, 'DEAT', 'DATE'),
      death_place: value(r, 'DEAT', 'PLAC'),
      burial_place: value(r, 'BURI', 'PLAC'),
      occupation: value(r, 'OCCU'),
      living,
      bio: noteText.slice(0, 20000),
      other_names: JSON.stringify(other.slice(0, 20)),
      residences: JSON.stringify(homes.slice(0, 40)),
    },
    famc,
    uids,
    born: birthYear || null,
    died: hasDeath || !!value(r, 'BURI', 'PLAC') || !!child(r, 'BURI'),
  };
}

// Which tree a file came from, so bringing in a newer copy of the same tree
// updates people instead of adding them again. Ancestry puts the tree's name
// and number in the header.
function treeOf(records, fileName) {
  const head = records.find((r) => r.tag === 'HEAD');
  const find = (node, tag) => {
    if (!node) return null;
    for (const c of node.children) {
      if (c.tag === tag) return c;
      const deeper = find(c, tag);
      if (deeper) return deeper;
    }
    return null;
  };
  const tree = find(head, '_TREE');
  const rin = tree ? value(tree, 'RIN') : '';
  const label = (tree?.value || '').trim() || fileName || 'Family tree file';
  if (rin) return { key: `tree:${rin}`, label };
  if (tree?.value) return { key: `tree:${fold(tree.value)}`, label };
  const file = head ? value(head, 'FILE') : '';
  return { key: `file:${fold(file || fileName || 'upload')}`, label };
}

const INSERT_COLS = ['first_name', 'middle_name', 'last_name', 'maiden_name', 'nickname', 'sex', 'birth_date', 'birth_place',
  'death_date', 'death_place', 'burial_place', 'occupation', 'living', 'bio', 'other_names', 'residences'];

// Bring in one GEDCOM file. People who are already on the tree are linked to
// instead of added again: for sure when the name, dates and family all agree,
// and their relatives come along with them. People who only might be someone
// already here are added, with a "might be the same person" note to check.
function importFile({ name, text }, userId) {
  const records = parseLines(text);
  const tree = treeOf(records, name);
  const notes = new Map(records.filter((r) => r.tag === 'NOTE' && r.xref).map((r) => [r.xref, r.value]));

  // Everyone in the file, and how they are related inside it.
  const people = new Map();
  for (const r of records.filter((x) => x.tag === 'INDI' && x.xref)) {
    const p = personFromIndi(r, notes);
    p.prof = profile(p.data);
    p.name = displayName(p.data);
    people.set(r.xref, p);
  }
  const fams = records.filter((x) => x.tag === 'FAM');
  const rel = new Map([...people.keys()].map((x) => [x, { parents: new Set(), partners: new Set(), children: new Set() }]));
  for (const f of fams) {
    const partners = f.children.filter((c) => c.tag === 'HUSB' || c.tag === 'WIFE').map((c) => c.value).filter((x) => people.has(x));
    const kids = f.children.filter((c) => c.tag === 'CHIL').map((c) => c.value).filter((x) => people.has(x));
    if (partners.length === 2) {
      rel.get(partners[0]).partners.add(partners[1]);
      rel.get(partners[1]).partners.add(partners[0]);
    }
    for (const k of kids) {
      for (const p of partners) {
        rel.get(k).parents.add(p);
        rel.get(p).children.add(k);
      }
    }
  }
  // Living people often have no birthday in the file, which used to make them
  // count as passed away: their details showed to everyone and they couldn't
  // find themselves when they joined. Guess from their family instead: young
  // kids, parents, partners or brothers and sisters mean they're likely living.
  const now = new Date().getFullYear();
  const youngAfter = (ids, year) => [...ids].some((y) => (people.get(y).born || 0) > year);
  for (const [x, p] of people) {
    if (p.data.living || p.died || p.born) continue;
    const r = rel.get(x);
    const sibs = new Set([...r.parents].flatMap((par) => [...rel.get(par).children]).filter((y) => y !== x));
    if (youngAfter(r.children, now - 70) || youngAfter(r.parents, now - 100) || youngAfter(r.partners, now - 95) || youngAfter(sibs, now - 95)) {
      p.data.living = 1;
    }
  }
  const fileRel = (x) => {
    const r = rel.get(x);
    return {
      parents: [...r.parents].map((y) => people.get(y).prof),
      partners: [...r.partners].map((y) => people.get(y).prof),
      children: [...r.children].map((y) => people.get(y).prof),
    };
  };

  // Everyone already on the tree.
  const rows = db.prepare('SELECT * FROM people').all();
  const byId = new Map(rows.map((p) => [p.id, p]));
  const prof = new Map(rows.map((p) => [p.id, profile(p)]));
  const dbRel = new Map(rows.map((p) => [p.id, { parents: [], partners: [], children: [] }]));
  for (const l of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) {
    dbRel.get(l.child_id)?.parents.push(l.parent_id);
    dbRel.get(l.parent_id)?.children.push(l.child_id);
  }
  for (const l of db.prepare('SELECT person1_id, person2_id FROM partnerships').all()) {
    dbRel.get(l.person1_id)?.partners.push(l.person2_id);
    dbRel.get(l.person2_id)?.partners.push(l.person1_id);
  }
  const dbRelProf = (id) => {
    const r = dbRel.get(id);
    return { parents: r.parents.map((y) => prof.get(y)), partners: r.partners.map((y) => prof.get(y)), children: r.children.map((y) => prof.get(y)) };
  };
  const index = new Map();
  for (const [id, p] of prof) {
    for (const s of p.surnames) {
      const k = soundex(s);
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(id);
    }
  }

  const map = new Map();
  const how = new Map();
  const taken = new Set();
  const link = (x, id, why) => {
    map.set(x, id);
    how.set(x, why);
    taken.add(id);
  };

  // 1. Brought in before from this same tree (or a program's own person id).
  const source = db.prepare('SELECT person_id FROM import_sources WHERE tree_key = ? AND xref = ?');
  for (const [x, p] of people) {
    let row = source.get(tree.key, x);
    for (const uid of p.uids) row = row || source.get('uid', uid);
    if (row && byId.has(row.person_id) && !taken.has(row.person_id)) link(x, row.person_id, 'again');
  }

  // 2. Score everyone else against people with a similar surname.
  const candidates = new Map();
  for (const [x, p] of people) {
    if (map.has(x)) continue;
    const ids = new Set();
    for (const s of p.prof.surnames) for (const id of index.get(soundex(s)) || []) ids.add(id);
    const list = [];
    for (const id of ids) {
      const c = compare(p.prof, prof.get(id));
      if (c.conflict) continue;
      const ov = relativeOverlap(fileRel(x), dbRelProf(id));
      const score = c.score + ov.n * 2;
      if (score >= MAYBE) list.push({ id, score, reasons: [...c.reasons, ...ov.reasons] });
    }
    list.sort((a, b) => b.score - a.score);
    if (list.length) candidates.set(x, list);
  }

  // 3. Sure matches: a clear winner, and nobody else in the file wants the same person.
  const wants = new Map();
  for (const [x, list] of candidates) {
    const [best, next] = list;
    if (best.score >= SURE && (!next || next.score <= best.score - 3) && !taken.has(best.id)) {
      if (!wants.has(best.id)) wants.set(best.id, []);
      wants.get(best.id).push(x);
    }
  }
  for (const [id, xs] of wants) if (xs.length === 1) link(xs[0], id, 'sure');

  // 4. Their families: once someone is matched, a parent, partner or child with
  // a matching name on both sides is the same person too.
  const queue = [...map.entries()];
  while (queue.length) {
    const [x, id] = queue.shift();
    for (const key of ['parents', 'partners', 'children']) {
      const mine = [...rel.get(x)[key]].filter((y) => !map.has(y));
      const theirs = dbRel.get(id)[key].filter((d) => !taken.has(d));
      for (const y of mine) {
        const allowSurname = key === 'partners' || (key === 'parents' && people.get(y).prof.sex === 'F');
        const fits = theirs.filter((d) => !taken.has(d) && sameRelative(people.get(y).prof, prof.get(d), { allowSurname }));
        if (fits.length !== 1) continue;
        // And no one else in the file fits that person just as well.
        const rivals = mine.filter((z) => z !== y && !map.has(z) && sameRelative(people.get(z).prof, prof.get(fits[0]), { allowSurname }));
        if (rivals.length) continue;
        link(y, fits[0], 'family');
        queue.push([y, fits[0]]);
      }
    }
  }

  const report = { file: name, tree: tree.label, people: people.size, added: 0, linked: 0, again: 0, maybe: 0, families: fams.length, skipped: 0, linked_names: [] };
  db.transaction(() => {
    // 5. Add everyone new. Fill in gaps on people who were already here.
    const insert = db.prepare(`INSERT INTO people (${INSERT_COLS.join(', ')}, created_by) VALUES (${INSERT_COLS.map(() => '?').join(', ')}, ?)`);
    for (const [x, p] of people) {
      if (map.has(x)) {
        const id = map.get(x);
        const cols = fillFrom(byId.get(id), p.data);
        const keys = Object.keys(cols);
        if (keys.length) {
          db.prepare(`UPDATE people SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
            .run(...keys.map((k) => cols[k]), id);
        }
        if (how.get(x) === 'again') report.again++;
        else {
          report.linked++;
          if (report.linked_names.length < 8) report.linked_names.push(displayName(byId.get(id)));
        }
      } else {
        const info = insert.run(...INSERT_COLS.map((k) => p.data[k]), userId || null);
        map.set(x, Number(info.lastInsertRowid));
        how.set(x, 'new');
        report.added++;
      }
    }

    // 6. Might be the same person: worth a look by someone who knows the family.
    const hasPair = db.prepare('SELECT 1 FROM merge_suggestions WHERE (person_id = ? AND other_id = ?) OR (person_id = ? AND other_id = ?)');
    const suggest = db.prepare('INSERT OR IGNORE INTO merge_suggestions(person_id, other_id, score, reasons, source) VALUES (?, ?, ?, ?, ?)');
    for (const [x, list] of candidates) {
      if (how.get(x) !== 'new') continue;
      const newId = map.get(x);
      let n = 0;
      for (const c of list) {
        if (n >= 3 || taken.has(c.id)) continue;
        if (hasPair.get(newId, c.id, c.id, newId)) continue;
        suggest.run(newId, c.id, c.score, JSON.stringify(c.reasons), tree.label);
        n++;
      }
      if (n) report.maybe++;
    }

    // 7. Families from the file, between whoever each record turned out to be.
    const fillCouple = db.prepare(`UPDATE partnerships SET
      kind = CASE WHEN kind = 'unknown' AND @kind IN ('married', 'engaged') THEN @kind ELSE kind END,
      start_date = CASE WHEN start_date = '' THEN @start_date ELSE start_date END,
      start_place = CASE WHEN start_place = '' THEN @start_place ELSE start_place END,
      end_reason = CASE WHEN end_reason = '' AND @end_reason != '' AND kind IN ('married', 'unknown') THEN @end_reason ELSE end_reason END,
      end_date = CASE WHEN end_date = '' THEN @end_date ELSE end_date END
      WHERE person1_id = @a AND person2_id = @b`);
    for (const f of fams) {
      const partnerNodes = f.children.filter((c) => c.tag === 'HUSB' || c.tag === 'WIFE');
      const partners = partnerNodes.map((c) => map.get(c.value)).filter(Boolean);
      if (partners.length === 2 && partners[0] !== partners[1]) {
        const div = child(f, 'DIV');
        const anul = child(f, 'ANUL');
        // Most files only say two people were a couple. Unless there is a wedding
        // (or a divorce), "Not sure" is the honest answer.
        const wed = ['MARR', 'MARB', 'MARC', 'MARL', 'MARS'].some((t) => child(f, t)) || div || anul;
        const couple = {
          kind: wed ? 'married' : child(f, 'ENGA') ? 'engaged' : 'unknown',
          start_date: value(f, child(f, 'ENGA') && !wed ? 'ENGA' : 'MARR', 'DATE'),
          start_place: value(f, child(f, 'ENGA') && !wed ? 'ENGA' : 'MARR', 'PLAC'),
          end_reason: div ? 'divorced' : anul ? 'annulled' : '',
          end_date: div ? value(f, 'DIV', 'DATE') : anul ? value(f, 'ANUL', 'DATE') : '',
        };
        addPartner(partners[0], partners[1], couple);
        // Already a couple here: fill in what this file knows that we didn't.
        fillCouple.run({ ...couple, a: Math.min(...partners), b: Math.max(...partners) });
      }
      for (const kidNode of f.children.filter((c) => c.tag === 'CHIL')) {
        const kid = map.get(kidNode.value);
        if (!kid) continue;
        // Ancestry and Family Tree Maker say how a child relates to each parent with _FREL and _MREL.
        const relWord = (tag) => ({ adopted: 'adopted', foster: 'foster', step: 'step', natural: 'birth', birth: 'birth' }[value(kidNode, tag).toLowerCase()]);
        const pedi = people.get(kidNode.value)?.famc.find((fc) => fc.fam === f.xref)?.kind;
        for (const parentNode of partnerNodes) {
          const parent = map.get(parentNode.value);
          if (!parent || parent === kid) continue;
          const kind = relWord(parentNode.tag === 'HUSB' ? '_FREL' : '_MREL') || pedi || 'birth';
          try {
            addParent(kid, parent, kind);
          } catch {
            // Links that would break the tree (like a third birth parent) are left out.
            report.skipped++;
          }
        }
      }
    }

    // 8. Remember which record became which person, for next time.
    const remember = db.prepare(`INSERT INTO import_sources(tree_key, xref, person_id, file_name) VALUES (?, ?, ?, ?)
      ON CONFLICT(tree_key, xref) DO UPDATE SET person_id = excluded.person_id, file_name = excluded.file_name, imported_at = CURRENT_TIMESTAMP`);
    for (const [x, p] of people) {
      remember.run(tree.key, x, map.get(x), name || '');
      for (const uid of p.uids) remember.run('uid', uid, map.get(x), name || '');
    }
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'root_person_id'").get() && map.size) {
      db.prepare("INSERT INTO settings(key, value) VALUES ('root_person_id', ?)").run(String(map.values().next().value));
    }
  })();
  return report;
}

// Bring in one or more files, one after another, so people in the second file
// can be matched with people from the first.
export function importGedcomFiles(files, { userId = null } = {}) {
  const reports = files.map((f) => importFile(f, userId));
  const sum = (k) => reports.reduce((n, r) => n + r[k], 0);
  return { files: reports, added: sum('added'), linked: sum('linked'), again: sum('again'), maybe: sum('maybe'), people: sum('people'), families: sum('families') };
}

export function importGedcom(text, opts = {}) {
  return importGedcomFiles([{ name: 'family-tree.ged', text }], opts);
}

// Dates are saved the way people read them ("About 1923", "12 March 1923",
// "Between May 1920 and 1925"). Family tree files want "ABT 1923",
// "12 MAR 1923" and "BET MAY 1920 AND 1925", so swap the words on the way out.
const MONTH_WORDS = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
export function gedDate(text) {
  return String(text || '').trim()
    .replace(/\b(about|around|circa|approx\.?|approximately)\s+/gi, 'ABT ')
    .replace(/^between\s+(.+?)\s+and\s+(.+)$/i, 'BET $1 AND $2')
    .replace(MONTH_WORDS, (m) => m.slice(0, 3).toUpperCase());
}

function gedLines(level, tag, text) {
  if (text === undefined || text === null || text === '') return [];
  if (tag === 'DATE') text = gedDate(text);
  const parts = String(text).split(/\r?\n/);
  const out = [];
  parts.forEach((part, i) => {
    const t = i === 0 ? tag : 'CONT';
    const lvl = i === 0 ? level : level + 1;
    let rest = part;
    out.push(`${lvl} ${t} ${rest.slice(0, 200)}`.trimEnd());
    rest = rest.slice(200);
    while (rest.length) {
      out.push(`${level + 1} CONC ${rest.slice(0, 200)}`);
      rest = rest.slice(200);
    }
  });
  return out;
}

export function exportGedcom({ includeLiving = true } = {}) {
  const people = db.prepare('SELECT * FROM people ORDER BY id').all();
  const lines = ['0 HEAD', '1 SOUR FamilyArchive', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8'];

  // Families: one per pair of partners, plus one per set of parents with children.
  const fams = new Map();
  const famFor = (a, b) => {
    const ids = [a, b].filter(Boolean).sort((x, y) => x - y);
    const key = ids.join('-');
    if (!fams.has(key)) fams.set(key, { parents: ids, children: [], marriage: null });
    return fams.get(key);
  };
  for (const pt of db.prepare('SELECT * FROM partnerships').all()) famFor(pt.person1_id, pt.person2_id).marriage = pt;
  // Children go in one family per kind of parent link: birth parents, adoptive parents, foster parents.
  const parentsOf = new Map();
  for (const r of db.prepare("SELECT parent_id, child_id, kind FROM parent_child WHERE kind IN ('birth', 'adopted', 'foster')").all()) {
    const key = `${r.child_id}|${r.kind}`;
    if (!parentsOf.has(key)) parentsOf.set(key, { kid: r.child_id, kind: r.kind, ids: [] });
    parentsOf.get(key).ids.push(r.parent_id);
  }
  const pediOf = new Map();
  for (const { kid, kind, ids } of parentsOf.values()) {
    const fam = famFor(ids[0], ids[1]);
    fam.children.push(kid);
    if (kind !== 'birth') pediOf.set(`${kid}|${fam.parents.join('-')}`, kind);
  }
  const famList = [...fams.values()].map((f, i) => ({ ...f, xref: `@F${i + 1}@` }));
  const famsByPerson = new Map();
  const famcByPerson = new Map();
  for (const f of famList) {
    for (const p of f.parents) famsByPerson.set(p, [...(famsByPerson.get(p) || []), f.xref]);
    for (const c of f.children) {
      famcByPerson.set(c, [...(famcByPerson.get(c) || []), { xref: f.xref, pedi: pediOf.get(`${c}|${f.parents.join('-')}`) }]);
    }
  }

  for (const p of people) {
    const hide = p.living && !includeLiving;
    lines.push(`0 @I${p.id}@ INDI`);
    const given = [p.first_name, p.middle_name].filter(Boolean).join(' ');
    lines.push(`1 NAME ${given} /${p.last_name}/`.replace(/\s+/g, ' ').trim());
    if (given) lines.push(`2 GIVN ${given}`);
    if (p.last_name) lines.push(`2 SURN ${p.last_name}`);
    if (p.nickname) lines.push(`2 NICK ${p.nickname}`);
    if (p.maiden_name && p.maiden_name !== p.last_name) lines.push(`1 NAME ${given} /${p.maiden_name}/`.replace(/\s+/g, ' '), '2 TYPE birth');
    if (!hide) {
      let others = [];
      try { others = JSON.parse(p.other_names || '[]'); } catch { others = []; }
      for (const n of others) {
        const words = String(n.name || '').trim().split(/\s+/);
        if (!words[0]) continue;
        const last = words.length > 1 ? words.pop() : '';
        lines.push(`1 NAME ${words.join(' ')} /${last}/`.replace(/\s+/g, ' ').trim());
        const type = { birth: 'birth', married: 'married', immigration: 'immigrant', religious: 'religious', aka: 'aka', nickname: 'aka', changed: 'aka' }[n.type];
        if (type) lines.push(`2 TYPE ${type}`);
        lines.push(...gedLines(2, 'DATE', n.date));
      }
    }
    if (p.sex !== 'U') lines.push(`1 SEX ${p.sex}`);
    if (!hide) {
      if (p.birth_date || p.birth_place) lines.push('1 BIRT', ...gedLines(2, 'DATE', p.birth_date), ...gedLines(2, 'PLAC', p.birth_place));
      if (p.death_date || p.death_place) lines.push('1 DEAT', ...gedLines(2, 'DATE', p.death_date), ...gedLines(2, 'PLAC', p.death_place));
      if (p.burial_place) lines.push('1 BURI', ...gedLines(2, 'PLAC', p.burial_place));
      lines.push(...gedLines(1, 'OCCU', p.occupation));
      let homes = [];
      try { homes = JSON.parse(p.residences || '[]'); } catch { homes = []; }
      for (const h of homes) {
        if (!h.place && !h.address && !h.note) continue;
        const date = h.from && h.to ? `FROM ${h.from} TO ${h.to}` : h.from ? `FROM ${h.from}` : h.to ? `TO ${h.to}` : '';
        lines.push('1 RESI', ...gedLines(2, 'DATE', date), ...gedLines(2, 'PLAC', h.place),
          ...gedLines(2, 'ADDR', h.address), ...gedLines(2, 'NOTE', h.note));
      }
      lines.push(...gedLines(1, 'NOTE', p.bio));
    }
    for (const x of famcByPerson.get(p.id) || []) lines.push(`1 FAMC ${x.xref}`, ...(x.pedi ? [`2 PEDI ${x.pedi}`] : []));
    for (const x of famsByPerson.get(p.id) || []) lines.push(`1 FAMS ${x}`);
  }
  const sexOf = new Map(people.map((p) => [p.id, p.sex]));
  for (const f of famList) {
    lines.push(`0 ${f.xref} FAM`);
    const [a, b] = f.parents;
    if (f.parents.length === 2 && sexOf.get(a) === 'F' && sexOf.get(b) !== 'F') {
      lines.push(`1 HUSB @I${b}@`, `1 WIFE @I${a}@`);
    } else {
      if (a) lines.push(`1 ${sexOf.get(a) === 'F' ? 'WIFE' : 'HUSB'} @I${a}@`);
      if (b) lines.push(`1 ${sexOf.get(b) === 'M' ? 'HUSB' : 'WIFE'} @I${b}@`);
    }
    for (const c of f.children) lines.push(`1 CHIL @I${c}@`);
    const m = f.marriage;
    if (m && m.kind === 'married' && (m.start_date || m.start_place)) {
      lines.push('1 MARR', ...gedLines(2, 'DATE', m.start_date), ...gedLines(2, 'PLAC', m.start_place));
    }
    if (m && m.kind === 'engaged') lines.push('1 ENGA', ...gedLines(2, 'DATE', m.start_date), ...gedLines(2, 'PLAC', m.start_place));
    if (m?.end_reason === 'divorced') lines.push(...(m.end_date ? ['1 DIV', ...gedLines(2, 'DATE', m.end_date)] : ['1 DIV Y']));
    if (m?.end_reason === 'annulled') lines.push(...(m.end_date ? ['1 ANUL', ...gedLines(2, 'DATE', m.end_date)] : ['1 ANUL Y']));
  }
  lines.push('0 TRLR');
  return lines.join('\n') + '\n';
}
