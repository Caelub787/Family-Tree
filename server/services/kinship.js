// Works out how people are related, like "great grandmother", "stepbrother" or
// "second cousin once removed", from the parent and partner links in the tree.
import { db } from '../db.js';

const guessKey = (childId, parentId) => `${childId}:${parentId}`;

// Relationships that go through a link someone marked as a guess read as
// "possible great aunt" and so on.
const maybe = (guess, name) => (guess && name ? `possible ${name}` : name);

function push(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

// people: [{ id, sex }], links: parent_child rows, couples: partnerships rows.
export function buildGraph(people, links, couples) {
  const sex = new Map(people.map((p) => [p.id, p.sex]));
  const parents = new Map();
  const children = new Map();
  const partners = new Map();
  // Step, foster and guardian links: child id -> [{ id, kind }] and parent id -> [{ id, kind }].
  const careParents = new Map();
  const careChildren = new Map();
  const guesses = new Set();
  for (const r of links) {
    const kind = r.kind || 'birth';
    if (r.guess) guesses.add(guessKey(r.child_id, r.parent_id));
    if (kind === 'birth' || kind === 'adopted') {
      push(parents, r.child_id, r.parent_id);
      push(children, r.parent_id, r.child_id);
    } else {
      push(careParents, r.child_id, { id: r.parent_id, kind, guess: !!r.guess });
      push(careChildren, r.parent_id, { id: r.child_id, kind, guess: !!r.guess });
    }
  }
  for (const r of couples) {
    const kind = r.kind || 'married';
    const end = r.end_reason || '';
    push(partners, r.person1_id, { id: r.person2_id, kind, end, guess: !!r.guess });
    push(partners, r.person2_id, { id: r.person1_id, kind, end, guess: !!r.guess });
  }
  return { sex, parents, children, partners, careParents, careChildren, guesses };
}

export function loadGraph() {
  return buildGraph(
    db.prepare('SELECT id, sex FROM people').all(),
    db.prepare('SELECT parent_id, child_id, kind, guess FROM parent_child').all(),
    db.prepare('SELECT person1_id, person2_id, kind, end_reason, guess FROM partnerships').all(),
  );
}

// Everyone above `id` (and `id` itself at 0): how many generations up they
// are, and whether the way up goes through a guessed link.
function ancestors(g, id) {
  const found = new Map([[id, { d: 0, guess: false }]]);
  let frontier = [id];
  let level = 0;
  while (frontier.length && level < 40) {
    level++;
    const next = [];
    for (const cur of frontier) {
      const curGuess = found.get(cur).guess;
      for (const p of g.parents.get(cur) || []) {
        const guess = curGuess || g.guesses.has(guessKey(cur, p));
        const had = found.get(p);
        if (!had) {
          found.set(p, { d: level, guess });
          next.push(p);
        } else if (had.d === level && had.guess && !guess) had.guess = false;
      }
    }
    frontier = next;
  }
  return found;
}

// Closest shared ancestor (ca): `up` generations above A, `down` generations above B.
// A sure path wins over a guessed one of the same length.
function bloodLink(aAnc, bAnc) {
  let best = null;
  for (const [anc, b] of bAnc) {
    const a = aAnc.get(anc);
    if (!a) continue;
    const guess = a.guess || b.guess;
    const steps = a.d + b.d;
    if (!best || steps < best.up + best.down || (steps === best.up + best.down && best.guess && !guess)) {
      best = { up: a.d, down: b.d, guess, ca: anc };
    }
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

// What B is to A, given the generation counts. `sex` is B's. `half` means the
// two lines only share one parent where they split.
function bloodName({ up, down }, sex, half = false) {
  if (up === 0 && down === 0) return 'you';
  if (up === 0) {
    if (down === 1) return word(sex, 'son', 'daughter', 'child');
    return `${greats(down - 2)}grand${word(sex, 'son', 'daughter', 'child')}`;
  }
  if (down === 0) {
    if (up === 1) return word(sex, 'father', 'mother', 'parent');
    return `${greats(up - 2)}grand${word(sex, 'father', 'mother', 'parent')}`;
  }
  const h = half ? 'half ' : '';
  if (up === 1 && down === 1) return h + word(sex, 'brother', 'sister', 'brother or sister');
  if (up === 1) {
    const base = word(sex, 'nephew', 'niece', 'niece or nephew');
    if (down === 2) return h + base;
    return `${h}${greats(down - 3)}grand${base}`;
  }
  if (down === 1) {
    const base = word(sex, 'uncle', 'aunt', 'aunt or uncle');
    if (up === 2) return h + base;
    return `${h}${greats(up - 2)}${base}`;
  }
  const degree = Math.min(up, down) - 1;
  const removed = Math.abs(up - down);
  const deg = ORDINAL[degree] || nth(degree);
  return `${h}${deg} cousin${removed ? ` ${TIMES[removed] || `${removed} times`} removed` : ''}`;
}

// Step and foster versions of a name: "stepbrother", "step grandmother", "foster sister".
const STEP_ONE_WORD = {
  brother: 'stepbrother',
  sister: 'stepsister',
  'brother or sister': 'stepbrother or stepsister',
  son: 'stepson',
  daughter: 'stepdaughter',
  child: 'stepchild',
  father: 'stepfather',
  mother: 'stepmother',
};
function careName(kind, name) {
  if (kind === 'step' && STEP_ONE_WORD[name]) return STEP_ONE_WORD[name];
  return `${kind === 'foster' ? 'foster' : 'step'} ${name}`;
}

// True when a couple split up (not counting one of them dying).
function isOver(p) {
  if (!p.end || p.end === 'death') return false;
  if (p.end === 'separated') return p.kind !== 'married';
  return true;
}

// Married (or a couple from old records where nobody is sure), so the family
// words like "mother in law" and "stepfather" fit.
const isFormal = (p) => p.kind === 'married' || p.kind === 'unknown';

function partnerWord(sex, p) {
  const ex = isOver(p) ? 'ex ' : '';
  if (p.kind === 'coparents') return word(sex, "child's father", "child's mother", "child's other parent");
  if (p.kind === 'partner' || p.kind === 'unknown') return `${ex}partner`;
  if (p.kind === 'engaged') return ex + word(sex, 'fiancé', 'fiancée', 'fiancé');
  return ex + word(sex, 'husband', 'wife', 'spouse');
}

const parentWord = (sex) => word(sex, 'father', 'mother', 'parent');

function careParentWord(sex, kind) {
  if (kind === 'guardian') return 'guardian';
  return careName(kind, parentWord(sex));
}

function careChildWord(sex, kind) {
  if (kind === 'guardian') return 'ward';
  return careName(kind, word(sex, 'son', 'daughter', 'child'));
}

// Only when both have two parents filled in and just one is the same. If a
// parent is missing we can't tell, so they are not called "half".
function isHalfSibling(g, a, b) {
  const pa = g.parents.get(a) || [];
  const pb = g.parents.get(b) || [];
  const shared = pa.filter((x) => pb.includes(x));
  return shared.length === 1 && pa.length >= 2 && pb.length >= 2;
}

// Where the two lines split at the shared ancestor, are the two children
// there only half brothers or sisters? Then it's a half uncle, half cousin...
function isHalfLink(g, aAnc, bAnc, link) {
  if (!link.up || !link.down) return false;
  const kidsOf = (ancMap, depth) => [...ancMap]
    .filter(([pid, v]) => v.d === depth && (g.parents.get(pid) || []).includes(link.ca))
    .map(([pid]) => pid);
  const xs = kidsOf(aAnc, link.up - 1);
  const ys = kidsOf(bAnc, link.down - 1);
  return xs.some((x) => ys.some((y) => x !== y && isHalfSibling(g, x, y)));
}

const sharedChildren = (g, a, b) => {
  const kids = g.children.get(b) || [];
  return (g.children.get(a) || []).filter((k) => kids.includes(k));
};

/*
  Returns a function that tells how anyone is related to `meId`, as words that
  read after "Your", like "great grandmother", "stepbrother" or "wife's sister".
  null means they are not connected to `meId` at all.
*/
export function relationsTo(meId, g = loadGraph(), { fallback = true, shared = null } = {}) {
  if (!meId || !g.sex.has(meId)) return () => null;
  // Shared between the label finders for different people, when names are
  // pieced together from more than one point of view.
  const cache = shared || { anc: new Map(), rules: new Map() };
  const anc = (id) => {
    if (!cache.anc.has(id)) cache.anc.set(id, ancestors(g, id));
    return cache.anc.get(id);
  };
  const myAnc = anc(meId);
  const myPartners = g.partners.get(meId) || [];
  const myParents = g.parents.get(meId) || [];

  const blood = (fromId, id) => {
    const fromAnc = anc(fromId);
    const toAnc = anc(id);
    const link = bloodLink(fromAnc, toAnc);
    if (!link) return null;
    const half = isHalfLink(g, fromAnc, toAnc, link);
    return { ...link, name: bloodName(link, g.sex.get(id), half) };
  };

  // People who stand in for one of my parents: step, foster and guardian
  // links, and a parent's husband or wife who is not my parent.
  const standIns = [...(g.careParents.get(meId) || [])];
  for (const par of myParents) {
    for (const p of g.partners.get(par) || []) {
      if (myAnc.has(p.id) || !isFormal(p)) continue;
      standIns.push({ id: p.id, kind: 'step', guess: p.guess || g.guesses.has(guessKey(meId, par)) });
    }
  }

  // My children, grandchildren and so on, and how far down they are.
  let myDesc = null;
  const descendants = () => {
    if (myDesc) return myDesc;
    myDesc = new Map([[meId, { d: 0, guess: false }]]);
    let frontier = [meId];
    for (let level = 1; frontier.length && level < 40; level++) {
      const next = [];
      for (const cur of frontier) {
        for (const k of g.children.get(cur) || []) {
          if (myDesc.has(k)) continue;
          myDesc.set(k, { d: level, guess: myDesc.get(cur).guess || g.guesses.has(guessKey(k, cur)) });
          next.push(k);
        }
      }
      frontier = next;
    }
    return myDesc;
  };

  // A husband, wife or partner of one of my blood relatives.
  function inLawName(rel, link, relId, id, sex) {
    const { up, down } = rel;
    if (link.kind === 'coparents') {
      // Named after the child they had together, if that child is in the tree.
      for (const kid of sharedChildren(g, relId, id)) {
        const k = blood(meId, kid);
        if (k && (k.up || k.down)) return { name: `${k.name}'s ${parentWord(sex)}`, guess: k.guess };
      }
      return { name: `${rel.name}'s ${partnerWord(sex, link)}` };
    }
    if (!isFormal(link)) return { name: `${rel.name}'s ${partnerWord(sex, link)}` };
    const former = isOver(link) ? 'former ' : '';
    // A parent's or grandparent's husband or wife who is not my blood.
    if (down === 0) {
      if (isOver(link) && up > 1) return { name: `${rel.name}'s ${partnerWord(sex, link)}` };
      return { name: former + careName('step', bloodName({ up, down: 0 }, sex)) };
    }
    if (up === 0 && down === 1) return { name: former + word(sex, 'son in law', 'daughter in law', 'child in law') };
    if (up === 1 && down === 1) return { name: former + word(sex, 'brother in law', 'sister in law', 'sibling in law') };
    // An uncle's wife is just called an aunt.
    if (down === 1 && up >= 2 && !isOver(link)) return { name: bloodName({ up, down }, sex) };
    return { name: `${rel.name}'s ${partnerWord(sex, link)}` };
  }

  // A blood relative of my husband, wife or partner.
  function partnersFamilyName(rel, sex, p) {
    const pWord = partnerWord(g.sex.get(p.id), p);
    if (!isFormal(p)) return `${pWord}'s ${rel.name}`;
    const former = isOver(p) ? 'former ' : '';
    if (rel.up === 1 && rel.down === 0) return former + word(sex, 'father in law', 'mother in law', 'parent in law');
    if (rel.up === 1 && rel.down === 1) return former + word(sex, 'brother in law', 'sister in law', 'sibling in law');
    if (rel.up === 0 && rel.down >= 1) return former + careName('step', bloodName({ up: 0, down: rel.down }, sex));
    return `${pWord}'s ${rel.name}`;
  }

  // Step, foster and guardian family that the rules above don't name.
  function stepName(id, sex) {
    const idParents = g.parents.get(id) || [];
    for (const s of standIns) {
      // A child of my stepfather: my stepbrother.
      if (idParents.includes(s.id)) {
        const guess = s.guess || g.guesses.has(guessKey(id, s.id));
        if (s.kind === 'guardian') return maybe(guess, `guardian's ${word(sex, 'son', 'daughter', 'child')}`);
        return maybe(guess, careName(s.kind, bloodName({ up: 1, down: 1 }, sex)));
      }
      // A parent or grandparent of my stepfather: my step grandfather.
      const up = s.kind !== 'guardian' && anc(s.id).get(id);
      if (up && up.d >= 1) return maybe(s.guess || up.guess, careName(s.kind, bloodName({ up: up.d + 1, down: 0 }, sex)));
    }
    // Other blood family of my stepfather: "stepfather's sister". Their
    // grandchildren are left to the pieced together names ("stepbrother's daughter").
    for (const s of standIns) {
      const rel = blood(s.id, id);
      if (!rel || (rel.up === 0 && rel.down >= 1) || rel.down === 0) continue;
      return maybe(s.guess || rel.guess, `${careParentWord(g.sex.get(s.id), s.kind)}'s ${rel.name}`);
    }
    // Step links on my parents, grandparents...: my stepbrother, step uncle, step grandmother.
    for (const [a, info] of myAnc) {
      if (info.d === 0) continue;
      const child = (g.careChildren.get(a) || []).find((x) => x.id === id && x.kind !== 'guardian');
      if (child) return maybe(info.guess || child.guess, careName(child.kind, bloodName({ up: info.d, down: 1 }, sex)));
      const parent = (g.careParents.get(a) || []).find((x) => x.id === id && x.kind !== 'guardian');
      if (parent) return maybe(info.guess || parent.guess, careName(parent.kind, bloodName({ up: info.d + 1, down: 0 }, sex)));
    }
    // A stepchild of my son: my step grandson.
    for (const [dId, info] of descendants()) {
      if (info.d === 0) continue;
      const child = (g.careChildren.get(dId) || []).find((x) => x.id === id && x.kind !== 'guardian');
      if (child) return maybe(info.guess || child.guess, careName(child.kind, bloodName({ up: 0, down: info.d + 1 }, sex)));
    }
    // A child or grandchild of my stepson: my step grandson.
    const idAnc = anc(id);
    for (const c of g.careChildren.get(meId) || []) {
      if (c.kind === 'guardian') continue;
      const down = idAnc.get(c.id);
      if (down && down.d >= 1) return maybe(c.guess || down.guess, careName(c.kind, bloodName({ up: 0, down: down.d + 1 }, sex)));
    }
    return null;
  }

  // Everything with a proper name. null when nothing fits.
  const rules = (id) => {
    if (id === meId) return 'you';
    if (!g.sex.has(id)) return null;
    const sex = g.sex.get(id);

    const direct = blood(meId, id);
    if (direct) return maybe(direct.guess, direct.name);

    // My step, foster or guardian parent, or a child I raised that way.
    const careParent = (g.careParents.get(meId) || []).find((x) => x.id === id);
    if (careParent) return maybe(careParent.guess, careParentWord(sex, careParent.kind));
    const careChild = (g.careChildren.get(meId) || []).find((x) => x.id === id);
    if (careChild) return maybe(careChild.guess, careChildWord(sex, careChild.kind));

    // My husband, wife or partner, or the other parent of my child.
    const mine = myPartners.find((p) => p.id === id);
    if (mine) {
      if (mine.kind === 'coparents') {
        const kids = sharedChildren(g, meId, id);
        const kidWord = kids.length > 1 ? 'children'
          : kids.length === 1 ? word(g.sex.get(kids[0]), 'son', 'daughter', 'child') : 'child';
        return maybe(mine.guess, `${kidWord}'s ${parentWord(sex)}`);
      }
      return maybe(mine.guess, partnerWord(sex, mine));
    }

    // Married to one of my blood relatives.
    let best = null;
    for (const p of g.partners.get(id) || []) {
      if (p.id === meId) continue;
      const rel = blood(meId, p.id);
      if (rel && (!best || rel.up + rel.down < best.rel.up + best.rel.down)) best = { rel, link: p };
    }
    if (best) {
      const n = inLawName(best.rel, best.link, best.link.id, id, sex);
      return maybe(best.rel.guess || best.link.guess || n.guess, n.name);
    }

    // A blood relative of my husband, wife or partner.
    // (Not the other parent of my child: their family is named after the child below.)
    for (const p of myPartners) {
      if (p.kind === 'coparents') continue;
      const rel = blood(p.id, id);
      if (!rel) continue;
      return maybe(p.guess || rel.guess, partnersFamilyName(rel, sex, p));
    }

    // Family of my child on their other parent's side: "son's half brother".
    let kidBest = null;
    for (const k of g.children.get(meId) || []) {
      const rel = blood(k, id);
      if (rel && (!kidBest || rel.up + rel.down < kidBest.rel.up + kidBest.rel.down)) kidBest = { k, rel };
    }
    if (kidBest) {
      const kidWord = word(g.sex.get(kidBest.k), 'son', 'daughter', 'child');
      return maybe(kidBest.rel.guess || g.guesses.has(guessKey(kidBest.k, meId)), `${kidWord}'s ${kidBest.rel.name}`);
    }

    return stepName(id, sex);
  };

  if (!fallback) return rules;

  // Anyone else connected by any chain of links gets a name pieced together
  // from the links on the shortest way there, like "stepfather's sister" or
  // "wife's sister's husband".
  let prev = null;
  const pathTo = (id) => {
    if (!prev) {
      prev = new Map([[meId, null]]);
      let frontier = [meId];
      for (let level = 0; frontier.length && level < 10; level++) {
        const next = [];
        for (const cur of frontier) {
          const near = [
            ...(g.parents.get(cur) || []),
            ...(g.children.get(cur) || []),
            ...(g.partners.get(cur) || []).map((p) => p.id),
            ...(g.careParents.get(cur) || []).map((p) => p.id),
            ...(g.careChildren.get(cur) || []).map((p) => p.id),
          ];
          for (const n of near) {
            if (prev.has(n)) continue;
            prev.set(n, cur);
            next.push(n);
          }
        }
        frontier = next;
      }
    }
    if (!prev.has(id)) return null;
    const path = [];
    for (let at = id; at != null; at = prev.get(at)) path.unshift(at);
    return path;
  };
  const rulesFrom = (id) => {
    if (id === meId) return rules;
    if (!cache.rules.has(id)) cache.rules.set(id, relationsTo(id, g, { fallback: false, shared: cache }));
    return cache.rules.get(id);
  };
  const pieced = (id) => {
    const path = pathTo(id);
    if (!path || path.length < 3) return null;
    const parts = [];
    let guess = false;
    let at = 0;
    while (at < path.length - 1) {
      const rel = rulesFrom(path[at]);
      let k = path.length - 1;
      let label = null;
      for (; k > at; k--) {
        label = rel(path[k]);
        if (label) break;
      }
      if (!label) return null;
      if (label.startsWith('possible ')) {
        guess = true;
        label = label.slice('possible '.length);
      }
      parts.push(label);
      if (parts.length > 4) return null;
      at = k;
    }
    return maybe(guess, parts.join("'s "));
  };

  return (id) => rules(id) ?? pieced(id);
}

export function relationshipBetween(meId, otherId) {
  return relationsTo(meId)(otherId);
}
