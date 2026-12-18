// Telling when two records are the same person: someone in a family tree file
// and someone already on the tree, or two people on the tree.
//
// It compares names (with nicknames and old country names, so "Bill" matches
// "William" and "Stanisław" matches "Stanley"), surnames (married and maiden
// names count, and close spellings like Kowalski and Kowalsky), sex, birth and
// death years, birth places, and the names of their parents, partners and
// children.
import { fold } from './places.js';

// Names that mean the same person. Each line is one group.
const NAME_GROUPS = `
william bill will willie billy wm wilhelm guillermo
robert bob rob bobby bert robbie
richard dick rick ricky rich
james jim jimmy jamie jas
john jack johnny jon jan johann johannes juan giovanni hans
joseph joe joey jos jozef józef giuseppe jose
charles charlie chuck chas karl carl
thomas tom tommy tomasz thos
edward ed eddie ted teddy edw
henry hank harry heinrich henryk
harold harry hal
frederick fred freddie fritz
alexander alex sandy alec aleksander
benjamin ben benny
daniel dan danny
david dave davey
stephen steven steve stefan
samuel sam sammy
michael mike mickey mick michal
anthony tony antoni antonio anton
andrew andy drew andrzej andreas
peter pete piotr pietro
paul pawel paolo
francis frank franciszek frantisek franz
frank franklin
walter walt wladyslaw władysław
stanley stan stanislaw stanisław
casimir kazimierz
albert al bert wojciech adalbert
lawrence larry laurence wawrzyniec
leonard leo len lenny
louis lou louie ludwik ludwig
george georg jerzy jorge
matthew matt mateusz matthias
nicholas nick nicky mikolaj nikolaus
patrick pat paddy
raymond ray
eugene gene
gerald gerry jerry
jerome jerry
elizabeth liz lizzie beth betty betsy eliza elsie elzbieta elżbieta lisa
margaret maggie peggy meg marge margie greta malgorzata małgorzata margarete
catherine katherine kathryn katharine kate kathy katie cathy kitty katarzyna kasia
mary molly polly mae mamie marie maria marianna mary-ann maryann
dorothy dot dottie dolly
patricia pat patty tricia
susan sue susie suzanne
helen nell nellie helena ellen elena
ann anna anne annie hannah
sophia sophie zofia sofia
hedwig jadwiga hattie
agnes agnieszka aggie
frances fran fanny franciszka
josephine jo josie jozefa
barbara barb barbie babs
rebecca becky becca
deborah debbie deb
jennifer jenny jen
virginia ginny
eleanor ellie nora elinor
theresa teresa terry tess tessa
christine christina chris tina krystyna
victoria vicky
cecilia cecily celia
rosalie rose rosa rozalia
louise lou louisa
`;
const GROUP_OF = new Map();
NAME_GROUPS.trim().split('\n').forEach((line, i) => {
  for (const n of line.trim().split(/\s+/)) {
    const k = fold(n);
    if (!GROUP_OF.has(k)) GROUP_OF.set(k, new Set());
    GROUP_OF.get(k).add(i);
  }
});

const sameGroup = (a, b) => {
  const ga = GROUP_OF.get(a);
  const gb = GROUP_OF.get(b);
  if (!ga || !gb) return false;
  for (const g of ga) if (gb.has(g)) return true;
  return false;
};

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

// American Soundex, so surnames spelled a little differently land together.
export function soundex(name) {
  const s = fold(name).replace(/[^a-z]/g, '');
  if (!s) return '';
  const code = { b: 1, f: 1, p: 1, v: 1, c: 2, g: 2, j: 2, k: 2, q: 2, s: 2, x: 2, z: 2, d: 3, t: 3, l: 4, m: 5, n: 5, r: 6 };
  let out = s[0];
  let last = code[s[0]] || 0;
  for (const ch of s.slice(1)) {
    const c = code[ch] || 0;
    if (c && c !== last) out += c;
    if (ch !== 'h' && ch !== 'w') last = c;
    if (out.length === 4) break;
  }
  return out.padEnd(4, '0');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const APPROX = /\b(abt|about|bef|before|aft|after|est|estimated|cal|circa|ca|c|around|bet|between|from|to)\b/i;

// { year, full: '1921-04-03' or '', rough } from text like "3 Apr 1921" or "About 1890".
export function readDate(text) {
  const t = String(text || '').trim();
  const y = t.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  if (!y) return null;
  const rough = APPROX.test(t);
  let full = '';
  const m = t.toLowerCase().match(/\b(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})\b/) || null;
  const m2 = t.toLowerCase().match(/\b([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/) || null;
  if (m && MONTHS.includes(m[2])) full = `${m[3]}-${MONTHS.indexOf(m[2]) + 1}-${Number(m[1])}`;
  else if (m2 && MONTHS.includes(m2[1])) full = `${m2[3]}-${MONTHS.indexOf(m2[1]) + 1}-${Number(m2[2])}`;
  return { year: Number(y[1]), full: rough ? '' : full, rough };
}

const firstPiece = (place) => fold(String(place || '').split(',')[0]);

// The shape used for comparing. `p` has the people table's columns (or the
// same keys from a GEDCOM record).
// Stand in names that say nothing about who someone was.
const NO_NAME = new Set(['unknown', 'unk', 'unnamed', 'private', 'living', 'baby', 'infant', 'stillborn', 'child', 'son', 'daughter',
  'mr', 'mrs', 'miss', 'ms', 'nn', 'fnu', 'lnu']);

export function profile(p) {
  let given = fold([p.first_name, p.middle_name].filter(Boolean).join(' ')).split(' ').filter((w) => w && w !== '?');
  if (given.length && NO_NAME.has(given[0])) given = [];
  const surnames = new Set();
  for (const s of [p.last_name, p.maiden_name]) {
    const k = fold(s);
    if (k && !NO_NAME.has(k) && k !== '?') surnames.add(k);
  }
  let others = p.other_names;
  if (typeof others === 'string') {
    try {
      others = JSON.parse(others);
    } catch {
      others = [];
    }
  }
  for (const n of Array.isArray(others) ? others : []) {
    const words = fold(n?.name).split(' ').filter(Boolean);
    if (words.length > 1) surnames.add(words[words.length - 1]);
  }
  return {
    first: given[0] || fold(p.nickname) || '',
    middle: given[1] || '',
    nick: fold(p.nickname),
    surnames,
    sex: p.sex === 'M' || p.sex === 'F' ? p.sex : '',
    birth: readDate(p.birth_date),
    death: readDate(p.death_date),
    bplace: firstPiece(p.birth_place),
  };
}

export function firstNameScore(a, b) {
  if (!a.first || !b.first) return 0;
  if (a.first === b.first) return 3;
  if (sameGroup(a.first, b.first) || (a.nick && (a.nick === b.first || sameGroup(a.nick, b.first)))
    || (b.nick && (b.nick === a.first || sameGroup(b.nick, a.first)))) return 2;
  const [s, l] = a.first.length <= b.first.length ? [a.first, b.first] : [b.first, a.first];
  if (s.length >= 3 && l.startsWith(s)) return 2;
  if (s.length >= 5 && editDistance(s, l) <= 1) return 2;
  if (s.length === 1 && l.startsWith(s)) return 1;
  // Middle name used as the first name ("Mary Helen" went by Helen).
  if ((a.middle && a.middle === b.first) || (b.middle && b.middle === a.first)) return 2;
  return 0;
}

export function surnameScore(a, b) {
  if (!a.surnames.size || !b.surnames.size) return 0;
  for (const s of a.surnames) if (b.surnames.has(s)) return 3;
  for (const s of a.surnames) {
    for (const t of b.surnames) {
      if (s.length >= 5 && t.length >= 5 && s[0] === t[0] && editDistance(s, t) <= 2) return 2;
      if (soundex(s) === soundex(t) && s.length >= 4 && t.length >= 4) return 2;
    }
  }
  return 0;
}

function yearCheck(x, y, label, out) {
  if (!x || !y) return 0;
  const gap = Math.abs(x.year - y.year);
  const allowed = x.rough || y.rough ? 5 : 2;
  if (gap > allowed) {
    out.conflict = `${label} years are too far apart (${x.year} and ${y.year})`;
    return 0;
  }
  if (x.full && y.full && x.full === y.full) {
    out.reasons.push(`Same ${label.toLowerCase()} date`);
    return 5;
  }
  if (x.full && y.full && x.full !== y.full && !x.rough && !y.rough && gap === 0) {
    // Same year, different day: probably a typo in one of them.
    out.reasons.push(`${label} in the same year (${x.year})`);
    return 2;
  }
  if (gap === 0) {
    out.reasons.push(`${label} in the same year (${x.year})`);
    return 3;
  }
  if (gap === 1 || x.rough || y.rough) {
    out.reasons.push(`${label} about the same time (${x.year} and ${y.year})`);
    return 1;
  }
  return 0;
}

// Same person? Returns { score, reasons, conflict }. Scores of about 11 or
// more are near certain, 7 to 10 are worth a look.
export function compare(a, b) {
  const out = { score: 0, reasons: [], conflict: '' };
  if (a.sex && b.sex && a.sex !== b.sex) {
    out.conflict = 'One is a man and one is a woman';
    return out;
  }
  const f = firstNameScore(a, b);
  const s = surnameScore(a, b);
  if (!f || !s) {
    out.conflict = 'Names are different';
    return out;
  }
  out.score += f + s;
  out.reasons.push(f === 3 && s === 3 ? 'Same name' : 'Very close names');
  if (a.middle && b.middle) {
    if (a.middle === b.middle || sameGroup(a.middle, b.middle)) {
      out.score += 1;
      out.reasons.push('Same middle name');
    } else if (a.middle[0] !== b.middle[0]) out.score -= 2;
  }
  out.score += yearCheck(a.birth, b.birth, 'Born', out);
  out.score += yearCheck(a.death, b.death, 'Died', out);
  if (out.conflict) return out;
  if (a.bplace && b.bplace && (a.bplace === b.bplace || a.bplace.includes(b.bplace) || b.bplace.includes(a.bplace))) {
    out.score += 1;
    out.reasons.push('Born in the same place');
  }
  return out;
}

// Could these two be the same relative of two people we already know are the
// same? Looser than compare(): their place in the family already says a lot.
// A wife or mother can have a different surname (maiden versus married).
export function sameRelative(a, b, { allowSurname = false } = {}) {
  if (a.sex && b.sex && a.sex !== b.sex) return false;
  const f = firstNameScore(a, b);
  if (f < 2) return false;
  if (!surnameScore(a, b) && !(allowSurname && f === 3) && a.surnames.size && b.surnames.size) return false;
  const out = { reasons: [], conflict: '' };
  yearCheck(a.birth, b.birth, 'Born', out);
  yearCheck(a.death, b.death, 'Died', out);
  return !out.conflict;
}

// How many of one person's relatives have the same names as the other's.
// `ra` and `rb` are { parents: [profile], partners: [profile], children: [profile] }.
export function relativeOverlap(ra, rb) {
  const reasons = [];
  let n = 0;
  const words = { parents: "Same parents' names", partners: "Same husband or wife's name", children: "Same children's names" };
  for (const key of ['parents', 'partners', 'children']) {
    let hits = 0;
    for (const x of ra[key] || []) {
      if ((rb[key] || []).some((y) => sameRelative(x, y, { allowSurname: key === 'partners' || (key === 'parents' && x.sex === 'F') }))) hits++;
    }
    if (hits) {
      reasons.push(words[key]);
      n += Math.min(hits, 2);
    }
  }
  return { n: Math.min(n, 4), reasons };
}

export const SURE = 11;
export const MAYBE = 6;
