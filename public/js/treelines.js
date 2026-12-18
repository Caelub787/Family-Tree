// The lines that join people on the tree.
//
// Each family (a couple or one parent, and their children) gets its own lane
// in the gap between two rows, so two families' lines never run along on top
// of each other. Where one family's line has to cross another's, the line
// underneath gets a small break, so a crossing never looks like a join: lines
// that touch are joined, lines with a break just pass by. Families whose lines
// run close together get different soft colours so you can follow each one.
// The chosen person's own lines, up to their parents, across to their partners
// and down to their kids, are drawn in teal on top so they're easy to follow.
// Pointing at a line (or tapping it) lights up that whole family.
//
// Both tree views use this. They describe what to draw as plain data:
//   families: [{ parents: [ids], tops: [{ x, y }], kids: [{ id, x, y, guess }] }]
//     tops are where the line leaves the parents: the middle of a couple
//     standing together, or each parent when they stand apart.
//   couples: [{ ids: [a, b], d: svg path, guess, ex, mark: { x, y } }]
// Positions are the middles of the cards, which sit on top of the lines.

const CORNER = 10; // how round the corners are
const GAP = 4.5; // half the break left in a line where another one passes over it
const STEP = 11; // space between lanes
const PAD = 16; // lines closer than this side by side count as touching
const EDGE = 9; // space kept between the lanes and the cards

// Soft colours for families whose lines run near each other. The first is the
// usual line colour, so a family with nobody close by just gets that. Each one
// has a stronger shade for when the family is lit up.
const TINTS = [
  ['#bcb7d6', '#6f66a6'], // lavender grey
  ['#dba7b7', '#a9506f'], // dusty rose
  ['#9dbfdc', '#3f78a8'], // sky
  ['#d6b98c', '#966f2f'], // sand
  ['#bfa1d6', '#7a4ba3'], // mauve
  ['#e3ad96', '#b25e3d'], // peach
  ['#a5acd9', '#4f59a6'], // periwinkle
];

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const r1 = (n) => Math.round(n * 10) / 10;

const NUDGE = 26; // how far a line moves over so it doesn't line up with another

// A line coming down from a parent right above another family's child looks
// like it carries on down to that child. Move those lines over a little,
// toward their own kids. Sets f.from: the tops to draw from.
function nudge(families) {
  for (const f of families) f.from = f.tops;
  for (const f of families) {
    if (f.tops.length !== 1) continue;
    const t = f.tops[0];
    const clash = families.some((g) => g !== f && Math.abs(g.tops[0].y - t.y) < 1
      && g.kids.some((k) => Math.abs(k.x - t.x) < 12));
    if (!clash) continue;
    const dir = Math.sign(mean(f.kids.map((k) => k.x)) - t.x) || 1;
    f.from = [{ x: t.x + dir * NUDGE, y: t.y }];
  }
}

// Where a family's lines start and end right now.
function measure(f) {
  f.top = Math.max(...f.from.map((t) => t.y));
  f.ax = mean(f.from.map((t) => t.x));
  f.kidTop = Math.min(...f.kids.map((k) => k.y));
  const xs = [...f.from.map((t) => t.x), ...f.kids.map((k) => k.x)];
  f.x0 = Math.min(...xs);
  f.x1 = Math.max(...xs);
}

const near = (x, f) => x > f.x0 - PAD && x < f.x1 + PAD;
const touches = (a, b) => a.x0 < b.x1 + PAD && b.x0 < a.x1 + PAD;

// How many lines cross if family a's lane is above family b's: a's lines down
// to its kids pass b's lane, and b's line down from its parents passes a's.
function crossings(a, b) {
  let n = 0;
  for (const k of a.kids) if (near(k.x, b)) n++;
  for (const t of b.from) if (near(t.x, a)) n++;
  return n;
}

function* orders(list) {
  if (list.length <= 1) {
    yield list;
    return;
  }
  for (let i = 0; i < list.length; i++) {
    const rest = [...list.slice(0, i), ...list.slice(i + 1)];
    for (const tail of orders(rest)) yield [list[i], ...tail];
  }
}

// Picks which of the touching families goes above which, so the fewest lines
// cross, using as few lanes as it can.
function stack(group) {
  let best = null;
  const tryOrder = (order) => {
    const lane = new Map();
    let cost = 0;
    order.forEach((f, i) => {
      let l = 0;
      for (let j = 0; j < i; j++) {
        const g = order[j];
        if (!touches(f, g)) continue;
        l = Math.max(l, lane.get(g) + 1);
        cost += crossings(g, f);
      }
      lane.set(f, l);
    });
    const lanes = Math.max(...lane.values()) + 1;
    if (!best || cost < best.cost || (cost === best.cost && lanes < best.lanes)) best = { cost, lanes, lane };
  };
  if (group.length <= 6) for (const order of orders(group)) tryOrder(order);
  else tryOrder([...group].sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0)));
  for (const [f, l] of best.lane) f.lane = l;
}

// Families in one row whose lines come close get different colours.
function tint(list) {
  const done = [];
  for (const f of [...list].sort((a, b) => a.lane - b.lane || a.x0 - b.x0)) {
    const used = new Set(done.filter((g) => touches(f, g)).map((g) => g.tint));
    let i = 0;
    while (used.has(i) && i < TINTS.length - 1) i++;
    f.tint = i;
    done.push(f);
  }
}

// Gives every family a lane. Call it once the cards are where they will end
// up; it saves each lane as a share of the gap, so the lanes can move along
// with the cards while they slide into place. cardH: how tall the cards are.
export function planLanes(families, cardH = 72) {
  const rows = new Map();
  nudge(families);
  for (const f of families) {
    measure(f);
    const key = Math.round(f.top);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(f);
  }
  for (const list of rows.values()) {
    list.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
    const groups = [];
    let group = [];
    let reach = -Infinity;
    for (const f of list) {
      if (group.length && f.x0 >= reach + PAD) {
        groups.push(group);
        group = [];
        reach = -Infinity;
      }
      group.push(f);
      reach = Math.max(reach, f.x1);
    }
    groups.push(group);
    groups.forEach(stack);
    tint(list);
    const n = Math.max(...list.map((f) => f.lane)) + 1;
    const top = list[0].top + cardH / 2 + EDGE;
    const bottom = Math.min(...list.map((f) => f.kidTop)) - cardH / 2 - EDGE;
    const step = n > 1 ? Math.min(STEP, Math.max(0, bottom - top) / (n - 1)) : 0;
    const mid = (top + bottom) / 2;
    for (const f of list) {
      const y = mid + (f.lane - (n - 1) / 2) * step;
      f.frac = (y - f.top) / ((f.kidTop - f.top) || 1);
    }
  }
}

/* ---------- Drawing ---------- */

// Drops repeated points and points in the middle of a straight run.
function tidy(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    const prev = out[out.length - 2];
    if (prev && last && ((Math.abs(prev[0] - last[0]) < 0.5 && Math.abs(last[0] - p[0]) < 0.5)
      || (Math.abs(prev[1] - last[1]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5))) out.pop();
    out.push(p);
  }
  return out;
}

const len = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const toward = (p, q, r) => {
  const d = len(p, q) || 1;
  return [p[0] + ((q[0] - p[0]) / d) * r, p[1] + ((q[1] - p[1]) / d) * r];
};

// A straight run from a to b. cuts(flat, at, from, to) gives the spots along
// it where another line passes over, and the run gets a small break there.
function run(a, b, cuts) {
  const end = ` L${r1(b[0])} ${r1(b[1])}`;
  if (!cuts) return end;
  const flat = Math.abs(a[1] - b[1]) < 0.5;
  if (!flat && Math.abs(a[0] - b[0]) > 0.5) return end;
  const i = flat ? 0 : 1;
  const fixed = flat ? a[1] : a[0];
  const pt = (v) => (flat ? `${r1(v)} ${r1(fixed)}` : `${r1(fixed)} ${r1(v)}`);
  const dir = Math.sign(b[i] - a[i]) || 1;
  const lo = Math.min(a[i], b[i]) + GAP + 1;
  const hi = Math.max(a[i], b[i]) - GAP - 1;
  const spots = cuts(flat, fixed).filter((v) => v > lo && v < hi).sort((p, q) => (p - q) * dir);
  // Lines very close together share one longer break.
  const breaks = [];
  for (const v of spots) {
    const last = breaks[breaks.length - 1];
    if (last && Math.abs(v - last.to) < GAP * 2 + 3) last.to = v;
    else breaks.push({ from: v, to: v });
  }
  let d = '';
  for (const { from, to } of breaks) d += ` L${pt(from - dir * GAP)} M${pt(to + dir * GAP)}`;
  return d + end;
}

// A line through the given corners, with round corners and breaks where others cross it.
function pathD(points, cuts) {
  const pts = tidy(points);
  if (pts.length < 2) return '';
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  let at = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    if (!next) {
      d += run(at, p, cuts);
      break;
    }
    const r = Math.min(CORNER, len(pts[i - 1], p) / 2, len(p, next) / 2);
    const before = toward(p, pts[i - 1], r);
    const after = toward(p, next, r);
    d += run(at, before, cuts);
    d += ` Q${r1(p[0])} ${r1(p[1])} ${r1(after[0])} ${r1(after[1])}`;
    at = after;
  }
  return d;
}

const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const keyOf = (ids) => ids.map(String).sort().join(',');

const guessMark = (x, y) => `<g class="guess-mark" transform="translate(${r1(x)}, ${r1(y)})"><circle r="11"></circle><text dy="4.5" text-anchor="middle">?</text><title>This link is a guess</title></g>`;

// Draws everything into an svg group.
//   highlight: the person whose lines are teal.
//   animate: the teal lines draw themselves in, from the parents down.
//   lit: false leaves the teal lines out (while the cards are still moving).
export function drawLines(layer, { families, couples }, { highlight = null, cardH = 72, animate = false, lit = true } = {}) {
  const hl = highlight == null || !lit ? null : String(highlight);
  nudge(families);
  const seen = new Map();
  for (const f of families) {
    measure(f);
    f.y = f.top + (f.frac ?? 0.5) * (f.kidTop - f.top);
    const k = keyOf(f.parents);
    const n = seen.get(k) || 0;
    seen.set(k, n + 1);
    f.key = n ? `${k}~${n}` : k;
  }

  // Every line as data first, so each one knows what crosses it.
  const paths = [];
  const downs = [];
  const litFlats = [];
  for (const f of families) {
    const one = f.from.length === 1;
    const mine = hl !== null && f.parents.some((p) => String(p) === hl);
    const kids = f.kids.map((k) => ({
      f,
      lit: mine || String(k.id) === hl,
      guess: k.guess,
      pts: one ? [[f.ax, f.from[0].y], [f.ax, f.y], [k.x, f.y], [k.x, k.y]] : [[f.ax, f.y], [k.x, f.y], [k.x, k.y]],
    }));
    f.lit = mine || kids.some((k) => k.lit);
    const trunks = one ? [] : f.from.map((t) => ({ f, lit: f.lit, pts: [[t.x, t.y], [t.x, f.y], [f.ax, f.y]] }));
    paths.push(...trunks, ...kids);
    for (const t of f.from) downs.push({ f, x: one ? f.ax : t.x, y0: t.y, y1: f.y });
    for (const k of f.kids) downs.push({ f, x: k.x, y0: f.y, y1: k.y });
    for (const p of [...trunks, ...kids]) {
      if (!p.lit) continue;
      const xs = p.pts.filter((q) => Math.abs(q[1] - f.y) < 0.5).map((q) => q[0]);
      if (xs.length > 1) litFlats.push({ f, y: f.y, x0: Math.min(...xs), x1: Math.max(...xs) });
    }
  }
  // Side to side runs break wherever an up and down line of another family
  // passes. Up and down runs only break under a teal side to side line, so the
  // teal always reads as the one on top.
  const cutsFor = (f) => (flat, at) => (flat
    ? downs.filter((v) => v.f !== f && v.y0 < at - 2 && v.y1 > at + 2).map((v) => v.x)
    : litFlats.filter((h) => h.f !== f && h.x0 < at - 2 && h.x1 > at + 2).map((h) => h.y));

  const base = [];
  const top = [];
  const marks = [];
  for (const c of couples) {
    const cls = `link${c.guess ? ' link-guess' : ''}${c.ex ? ' link-ex' : ''}`;
    const k = attr(keyOf(c.ids));
    base.push(`<path class="${cls}" data-k="${k}" d="${c.d}"></path>`);
    if (hl !== null && c.ids.some((id) => String(id) === hl)) {
      top.push(`<path class="${cls} link-hl${animate && !c.guess ? ' draw' : ''}" data-k="${k}"${animate ? ' pathLength="1"' : ''} d="${c.d}"></path>`);
    }
    if (c.guess && c.mark) marks.push(guessMark(c.mark.x, c.mark.y));
  }
  const byFamily = new Map(families.map((f) => [f, []]));
  for (const p of paths) {
    const cls = `link${p.guess ? ' link-guess' : ''}`;
    byFamily.get(p.f).push(`<path class="${cls}" d="${pathD(p.pts, cutsFor(p.f))}"></path>`);
    if (p.lit) {
      const draw = animate && !p.guess;
      top.push(`<path class="${cls} link-hl${draw ? ' draw' : ''}" data-k="${attr(p.f.key)}"${draw ? ' pathLength="1"' : ''} d="${pathD(p.pts)}"></path>`);
    }
  }
  for (const f of families) {
    const [c, strong] = TINTS[f.tint || 0];
    base.push(`<g class="fam" data-k="${attr(f.key)}" style="--c:${c};--cs:${strong}">${byFamily.get(f).join('')}</g>`);
    for (const k of f.kids) if (k.guess) marks.push(guessMark(k.x, (f.y + k.y - cardH / 2) / 2));
  }
  layer.innerHTML = base.join('') + top.join('') + marks.join('');

  // Where each family's lines can be seen, for finding the one under a finger.
  const half = cardH / 2;
  layer._fams = families.map((f) => {
    const xs = [f.ax, ...f.from.map((t) => t.x), ...f.kids.map((k) => k.x)];
    const segs = [{ flat: true, at: f.y, from: Math.min(...xs), to: Math.max(...xs) }];
    for (const v of downs) {
      if (v.f !== f) continue;
      const a = v.y0 === f.y ? v.y0 : v.y0 + half;
      const b = v.y1 === f.y ? v.y1 : v.y1 - half;
      if (b > a) segs.push({ flat: false, at: v.x, from: a, to: b });
    }
    return { key: f.key, parents: f.parents.map(String), kids: f.kids.map((k) => String(k.id)), segs };
  });
  showFocus(layer);
}

// Lights up one family's lines (by key) and fades the rest. The lines stay
// put, so the fade can ease in and out.
function showFocus(layer) {
  const key = layer._focus ?? null;
  const on = key !== null && layer._fams?.some((f) => f.key === key);
  layer.classList.toggle('has-focus', on);
  for (const el of layer.querySelectorAll('[data-k]')) el.classList.toggle('focus', on && el.dataset.k === key);
}

// The family whose line is under a spot on the screen, within reach pixels.
export function lineNear(layer, clientX, clientY, reach = 12) {
  if (!layer?._fams?.length || !layer.getScreenCTM) return null;
  const m = layer.getScreenCTM();
  if (!m) return null;
  const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
  const tol = reach / (Math.hypot(m.a, m.b) || 1);
  let best = null;
  let bestD = tol;
  for (const f of layer._fams) {
    for (const s of f.segs) {
      const along = s.flat ? p.x : p.y;
      const across = s.flat ? p.y : p.x;
      const off = Math.max(0, s.from - along, along - s.to);
      const d = Math.hypot(off, across - s.at);
      if (d < bestD) {
        bestD = d;
        best = f.key;
      }
    }
  }
  return best;
}

// Hooks up pointing at and tapping lines. With a mouse, the family under the
// pointer lights up. A tap (or click) on a line keeps that family lit and fades
// everyone else's cards too, until you tap it again or tap somewhere empty.
//   el: the box the tree is in. layer(): the svg group the lines are in.
//   cards(): [{ node, id }] for every card. isCard(target): true over a card.
export function lineFocus({ el, layer, cards, isCard }) {
  let pinned = null;
  let hovered = null;
  let frame = 0;
  let last = null;
  const show = () => {
    const ly = layer();
    if (!ly) return;
    const key = pinned ?? hovered;
    ly._focus = key;
    showFocus(ly);
    const fam = pinned && ly._fams?.find((f) => f.key === pinned);
    const ids = fam ? new Set([...fam.parents, ...fam.kids]) : null;
    el.classList.toggle('lines-pinned', !!fam);
    for (const { node, id } of cards()) node.classList.toggle('in-focus', !!ids && ids.has(String(id)));
  };
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    last = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const key = last.buttons || isCard(last.target) ? null : lineNear(layer(), last.clientX, last.clientY);
      el.classList.toggle('over-line', key !== null);
      if (key !== hovered) {
        hovered = key;
        show();
      }
    });
  });
  el.addEventListener('pointerleave', () => {
    el.classList.remove('over-line');
    if (hovered === null) return;
    hovered = null;
    show();
  });
  el.addEventListener('click', (e) => {
    if (e.target.closest?.('button, a, input, select, textarea, label')) return;
    if (isCard(e.target)) {
      if (pinned !== null) {
        pinned = null;
        show();
      }
      return;
    }
    const key = lineNear(layer(), e.clientX, e.clientY, 18);
    const next = key !== null && key !== pinned ? key : null;
    if (next === pinned) return;
    pinned = next;
    show();
  });
  return {
    // Call after the lines are drawn again, so the faded cards stay right.
    refresh: show,
    clear() {
      pinned = null;
      hovered = null;
      show();
    },
  };
}
