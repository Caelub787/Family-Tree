// GEDCOM is the standard file format that Ancestry, FamilySearch, MyHeritage and
// most family tree programs can import and export.
import { db } from '../db.js';
import { addParent, addPartner } from './people.js';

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

export function importGedcom(text) {
  const records = parseLines(text);
  const idMap = new Map();
  let people = 0;
  let families = 0;
  const notes = new Map(records.filter((r) => r.tag === 'NOTE' && r.xref).map((r) => [r.xref, r.value]));

  db.transaction(() => {
    const insert = db.prepare(`INSERT INTO people (first_name, middle_name, last_name, maiden_name, nickname, sex, birth_date,
      birth_place, death_date, death_place, burial_place, occupation, living, bio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of records.filter((x) => x.tag === 'INDI')) {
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
      const [first, ...middle] = given.split(' ');
      const sex = ['M', 'F'].includes(value(r, 'SEX').toUpperCase()) ? value(r, 'SEX').toUpperCase() : 'U';
      const hasDeath = !!child(r, 'DEAT');
      const noteText = r.children.filter((c) => c.tag === 'NOTE')
        .map((c) => (notes.has(c.value) ? notes.get(c.value) : c.value)).filter(Boolean).join('\n\n');
      const birthYear = Number((value(r, 'BIRT', 'DATE').match(/\b(\d{4})\b/) || [])[1]);
      const living = !hasDeath && birthYear && birthYear > new Date().getFullYear() - 100 ? 1 : 0;
      const info = insert.run(first || '', middle.join(' '), surname, maiden, value(r, 'NAME', 'NICK') || value(r, 'NICK'), sex,
        value(r, 'BIRT', 'DATE'), value(r, 'BIRT', 'PLAC'), value(r, 'DEAT', 'DATE'), value(r, 'DEAT', 'PLAC'),
        value(r, 'BURI', 'PLAC'), value(r, 'OCCU'), living, noteText.slice(0, 20000));
      idMap.set(r.xref, Number(info.lastInsertRowid));
      people++;
    }
    for (const f of records.filter((x) => x.tag === 'FAM')) {
      const partners = f.children.filter((c) => c.tag === 'HUSB' || c.tag === 'WIFE').map((c) => idMap.get(c.value)).filter(Boolean);
      const kids = f.children.filter((c) => c.tag === 'CHIL').map((c) => idMap.get(c.value)).filter(Boolean);
      if (partners.length === 2) {
        addPartner(partners[0], partners[1], {
          kind: child(f, 'DIV') ? 'divorced' : 'married',
          start_date: value(f, 'MARR', 'DATE'),
          start_place: value(f, 'MARR', 'PLAC'),
        });
      }
      for (const kid of kids) {
        for (const parent of partners) {
          try {
            addParent(kid, parent);
          } catch {
            // Skip links that would break the tree (for example a third parent).
          }
        }
      }
      families++;
    }
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'root_person_id'").get() && idMap.size) {
      db.prepare("INSERT INTO settings(key, value) VALUES ('root_person_id', ?)").run(String(idMap.values().next().value));
    }
  })();
  return { people, families };
}

function gedLines(level, tag, text) {
  if (text === undefined || text === null || text === '') return [];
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
  const parentsOf = new Map();
  for (const r of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) {
    if (!parentsOf.has(r.child_id)) parentsOf.set(r.child_id, []);
    parentsOf.get(r.child_id).push(r.parent_id);
  }
  for (const [kid, ps] of parentsOf) famFor(ps[0], ps[1]).children.push(kid);
  const famList = [...fams.values()].map((f, i) => ({ ...f, xref: `@F${i + 1}@` }));
  const famsByPerson = new Map();
  const famcByPerson = new Map();
  for (const f of famList) {
    for (const p of f.parents) famsByPerson.set(p, [...(famsByPerson.get(p) || []), f.xref]);
    for (const c of f.children) famcByPerson.set(c, [...(famcByPerson.get(c) || []), f.xref]);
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
    if (p.sex !== 'U') lines.push(`1 SEX ${p.sex}`);
    if (!hide) {
      if (p.birth_date || p.birth_place) lines.push('1 BIRT', ...gedLines(2, 'DATE', p.birth_date), ...gedLines(2, 'PLAC', p.birth_place));
      if (p.death_date || p.death_place) lines.push('1 DEAT', ...gedLines(2, 'DATE', p.death_date), ...gedLines(2, 'PLAC', p.death_place));
      if (p.burial_place) lines.push('1 BURI', ...gedLines(2, 'PLAC', p.burial_place));
      lines.push(...gedLines(1, 'OCCU', p.occupation));
      lines.push(...gedLines(1, 'NOTE', p.bio));
    }
    for (const x of famcByPerson.get(p.id) || []) lines.push(`1 FAMC ${x}`);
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
    if (f.marriage && (f.marriage.start_date || f.marriage.start_place)) {
      lines.push('1 MARR', ...gedLines(2, 'DATE', f.marriage.start_date), ...gedLines(2, 'PLAC', f.marriage.start_place));
    }
    if (f.marriage?.kind === 'divorced') lines.push('1 DIV Y');
  }
  lines.push('0 TRLR');
  return lines.join('\n') + '\n';
}
