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
      birth_place, death_date, death_place, burial_place, occupation, living, bio, other_names, residences)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // How each child is linked to each family (birth, adopted, foster...), from FAMC PEDI.
    const pedi = new Map();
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
      // Every other name they went by, kept as a list of name changes.
      const plain = (n) => n.value.replace(/\//g, ' ').replace(/\s+/g, ' ').trim();
      const other = [];
      for (const n of names.slice(1)) {
        if (n === birthName && maiden) continue;
        const t = typeOf(n);
        const type = { birth: 'birth', maiden: 'birth', married: 'married', aka: 'aka', immigrant: 'immigration', religious: 'religious', nickname: 'nickname' }[t] || 'other';
        if (plain(n)) other.push({ type, name: plain(n), date: value(n, 'DATE'), note: '' });
      }
      for (const fc of r.children.filter((c) => c.tag === 'FAMC')) {
        const kind = { adopted: 'adopted', foster: 'foster', birth: 'birth', step: 'step' }[value(fc, 'PEDI').toLowerCase()];
        if (kind) pedi.set(`${r.xref}|${fc.value}`, kind);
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
      const info = insert.run(first || '', middle.join(' '), surname, maiden, value(r, 'NAME', 'NICK') || value(r, 'NICK'), sex,
        value(r, 'BIRT', 'DATE'), value(r, 'BIRT', 'PLAC'), value(r, 'DEAT', 'DATE'), value(r, 'DEAT', 'PLAC'),
        value(r, 'BURI', 'PLAC'), value(r, 'OCCU'), living, noteText.slice(0, 20000), JSON.stringify(other.slice(0, 20)),
        JSON.stringify(homes.slice(0, 40)));
      idMap.set(r.xref, Number(info.lastInsertRowid));
      people++;
    }
    for (const f of records.filter((x) => x.tag === 'FAM')) {
      const partners = f.children.filter((c) => c.tag === 'HUSB' || c.tag === 'WIFE').map((c) => idMap.get(c.value)).filter(Boolean);
      const kids = f.children.filter((c) => c.tag === 'CHIL').map((c) => idMap.get(c.value)).filter(Boolean);
      if (partners.length === 2) {
        const div = child(f, 'DIV');
        const anul = child(f, 'ANUL');
        addPartner(partners[0], partners[1], {
          kind: child(f, 'MARR') || div || anul || !kids.length ? 'married' : 'partner',
          start_date: value(f, 'MARR', 'DATE'),
          start_place: value(f, 'MARR', 'PLAC'),
          end_reason: div ? 'divorced' : anul ? 'annulled' : '',
          end_date: div ? value(f, 'DIV', 'DATE') : anul ? value(f, 'ANUL', 'DATE') : '',
        });
      }
      const kidNodes = f.children.filter((c) => c.tag === 'CHIL');
      for (const kidNode of kidNodes) {
        const kid = idMap.get(kidNode.value);
        if (!kid) continue;
        // Ancestry and Family Tree Maker say how a child relates to each parent with _FREL and _MREL.
        const rel = (tag) => ({ adopted: 'adopted', foster: 'foster', step: 'step', natural: 'birth', birth: 'birth' }[value(kidNode, tag).toLowerCase()]);
        for (const parentNode of f.children.filter((c) => c.tag === 'HUSB' || c.tag === 'WIFE')) {
          const parent = idMap.get(parentNode.value);
          if (!parent) continue;
          const kind = rel(parentNode.tag === 'HUSB' ? '_FREL' : '_MREL') || pedi.get(`${kidNode.value}|${f.xref}`) || 'birth';
          try {
            addParent(kid, parent, kind);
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
