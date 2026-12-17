// Works out how people are related, like "great grandmother" or
// "second cousin once removed", from the parent and partner links in the tree.
import { db } from '../db.js';

function push(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

export function loadGraph() {
  const sex = new Map(db.prepare('SELECT id, sex FROM people').all().map((p) => [p.id, p.sex]));
  const parents = new Map();
  const partners = new Map();
  for (const r of db.prepare('SELECT parent_id, child_id FROM parent_child').all()) push(parents, r.child_id, r.parent_id);
  for (const r of db.prepare('SELECT person1_id, person2_id, kind FROM partnerships').all()) {
    push(partners, r.person1_id, { id: r.person2_id, kind: r.kind });
    push(partners, r.person2_id, { id: r.person1_id, kind: r.kind });
  }
  return { sex, parents, partners };
}

// Everyone above `id` (and `id` itself at 0) with how many generations up they are.
function ancestors(g, id) {
  const depth = new Map([[id, 0]]);
  let frontier = [id];
  let level = 0;
  while (frontier.length && level < 40) {
    level++;
    const next = [];
    for (const cur of frontier) {
      for (const p of g.parents.get(cur) || []) {
        if (!depth.has(p)) {
          depth.set(p, level);
          next.push(p);
        }
      }
    }
    frontier = next;
  }
  return depth;
}

// Closest shared ancestor: `up` generations above A, `down` generations above B.
function bloodLink(aAnc, bAnc) {
  let best = null;
  for (const [anc, down] of bAnc) {
    const up = aAnc.get(anc);
    if (up === undefined) continue;
    if (!best || up + down < best.up + best.down) best = { up, down };
  }
  return best;
}

const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const TIMES = ['', 'once', 'twice', 'three times', 'four times', 'five times', 'six times'];

function nth(n) {
  const suffix = n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th';
  return `${n}${suffix}`;
}

// "great grand", "great great grand", "3rd great grand" ...
function greats(count) {
  if (count <= 0) return '';
  if (count <= 2) return 'great '.repeat(count);
  return `${nth(count)} great `;
}

function word(sex, male, female, neutral) {
  return sex === 'M' ? male : sex === 'F' ? female : neutral;
}

// What B is to A, given the generation counts. `sex` is B's.
function bloodName({ up, down }, sex, half) {
  if (up === 0 && down === 0) return 'you';
  if (up === 0) {
    const base = word(sex, 'son', 'daughter', 'child');
    if (down === 1) return base;
    return `${greats(down - 2)}grand${word(sex, 'son', 'daughter', 'child')}`;
  }
  if (down === 0) {
    if (up === 1) return word(sex, 'father', 'mother', 'parent');
    return `${greats(up - 2)}grand${word(sex, 'father', 'mother', 'parent')}`;
  }
  if (up === 1 && down === 1) return `${half ? 'half ' : ''}${word(sex, 'brother', 'sister', 'brother or sister')}`;
  if (up === 1) {
    const base = word(sex, 'nephew', 'niece', 'niece or nephew');
    if (down === 2) return base;
    return `${greats(down - 3)}grand${base}`;
  }
  if (down === 1) {
    const base = word(sex, 'uncle', 'aunt', 'aunt or uncle');
    if (up === 2) return base;
    return `${greats(up - 2)}${base}`;
  }
  const degree = Math.min(up, down) - 1;
  const removed = Math.abs(up - down);
  const deg = ORDINAL[degree] || nth(degree);
  return `${deg} cousin${removed ? ` ${TIMES[removed] || `${removed} times`} removed` : ''}`;
}

function partnerWord(sex, kind) {
  const ex = kind === 'divorced' ? 'ex ' : '';
  if (kind === 'partner') return 'partner';
  if (kind === 'engaged') return word(sex, 'fiancé', 'fiancée', 'fiancé');
  return ex + word(sex, 'husband', 'wife', 'spouse');
}

function isHalfSibling(g, a, b) {
  const pa = g.parents.get(a) || [];
  const pb = g.parents.get(b) || [];
  const shared = pa.filter((x) => pb.includes(x));
  return shared.length === 1 && (pa.length === 2 || pb.length === 2);
}

/*
  Returns a function that tells how anyone is related to `meId`, as words that
  read after "Your", like "great grandmother" or "wife's sister". null means we
  could not find a connection.
*/
export function relationsTo(meId, g = loadGraph()) {
  if (!meId || !g.sex.has(meId)) return () => null;
  const myAnc = ancestors(g, meId);
  const ancCache = new Map([[meId, myAnc]]);
  const anc = (id) => {
    if (!ancCache.has(id)) ancCache.set(id, ancestors(g, id));
    return ancCache.get(id);
  };
  const myPartners = g.partners.get(meId) || [];

  const blood = (fromAnc, fromId, id) => {
    const link = bloodLink(fromAnc, anc(id));
    if (!link) return null;
    const half = link.up === 1 && link.down === 1 && isHalfSibling(g, fromId, id);
    return { ...link, name: bloodName(link, g.sex.get(id), half) };
  };

  return (id) => {
    if (id === meId) return 'you';
    if (!g.sex.has(id)) return null;
    const sex = g.sex.get(id);

    const direct = blood(myAnc, meId, id);
    if (direct) return direct.name;

    // Married to me.
    const mine = myPartners.find((p) => p.id === id);
    if (mine) return partnerWord(sex, mine.kind);

    // Married to one of my blood relatives.
    let best = null;
    for (const p of g.partners.get(id) || []) {
      if (p.id === meId) continue;
      const rel = blood(myAnc, meId, p.id);
      if (rel && (!best || rel.up + rel.down < best.rel.up + best.rel.down)) best = { rel, kind: p.kind };
    }
    if (best) {
      const { up, down } = best.rel;
      if (up === 1 && down === 0) return word(sex, 'stepfather', 'stepmother', 'step parent');
      if (up === 0 && down === 1) return word(sex, 'son in law', 'daughter in law', 'child in law');
      if (up === 1 && down === 1) return word(sex, 'brother in law', 'sister in law', 'sibling in law');
      // An uncle's wife is just called an aunt.
      if (down === 1 && up >= 2 && best.kind !== 'divorced') return bloodName({ up, down }, sex, false);
      return `${best.rel.name}'s ${partnerWord(sex, best.kind)}`;
    }

    // A blood relative of my husband, wife or partner.
    for (const p of myPartners) {
      const rel = blood(anc(p.id), p.id, id);
      if (!rel) continue;
      if (rel.up === 1 && rel.down === 0) return word(sex, 'father in law', 'mother in law', 'parent in law');
      if (rel.up === 1 && rel.down === 1) return word(sex, 'brother in law', 'sister in law', 'sibling in law');
      if (rel.up === 0 && rel.down === 1) return word(sex, 'stepson', 'stepdaughter', 'stepchild');
      return `${partnerWord(g.sex.get(p.id), p.kind)}'s ${rel.name}`;
    }
    return null;
  };
}

export function relationshipBetween(meId, otherId) {
  return relationsTo(meId)(otherId);
}
