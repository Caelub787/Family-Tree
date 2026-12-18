// The lines that join people on the tree.
//
// Each family (a couple or one parent, and their children) gets its own lane
// in the gap between two rows, so two families' lines never run along on top
// of each other. Where one family's line has to cross another's it hops over
// it with a little bump, so a crossing never looks like a join. Small dots mark
// where a line really does split off to a child. The chosen person's own lines,
// up to their parents, across to their partners and down to their kids, are
// drawn in teal on top so they're easy to follow.
//
// Both tree views use this. They describe what to draw as plain data:
//   families: [{ parents: [ids], tops: [{ x, y }], kids: [{ id, x, y, guess }] }]
//     tops are where the line leaves the parents: the middle of a couple
//     standing together, or each parent when they stand apart.
//   couples: [{ ids: [a, b], d: svg path, guess, ex, mark: { x, y } }]
// Positions are the middles of the cards, which sit on top of the lines.

const CORNER = 10; // how round the corners are
const HOP = 5; // size of the bump where one line crosses another
const STEP = 11; // space between lanes
const PAD = 16; // lines closer than this side by side count as touching
const EDGE = 9; // space kept between the lanes and the cards
const DOT = 2.8;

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

// A straight run from a to b. Side to side runs bump over the lines in hopsAt.
function run(a, b, hopsAt) {
  if (Math.abs(a[1] - b[1]) > 0.5 || !hopsAt) return ` L${r1(b[0])} ${r1(b[1])}`;
  const y = a[1];
  const dir = Math.sign(b[0] - a[0]) || 1;
  const lo = Math.min(a[0], b[0]) + HOP + 1;
  const hi = Math.max(a[0], b[0]) - HOP - 1;
  const xs = hopsAt(y).filter((x) => x > lo && x < hi).sort((p, q) => (p - q) * dir);
  let d = '';
  // Lines very close together get one wider bump.
  const bumps = [];
  for (const x of xs) {
    const last = bumps[bumps.length - 1];
    if (last && Math.abs(x - last.to) < HOP * 2 + 3) last.to = x;
    else bumps.push({ from: x, to: x });
  }
  for (const { from, to } of bumps) {
    const start = from - dir * HOP;
    const end = to + dir * HOP;
    const rx = Math.abs(end - start) / 2;
    d += ` L${r1(start)} ${r1(y)} A${r1(rx)} ${HOP} 0 0 ${dir > 0 ? 1 : 0} ${r1(end)} ${r1(y)}`;
  }
  return `${d} L${r1(b[0])} ${r1(b[1])}`;
}

// A line through the given corners, with round corners and bumps over crossings.
function pathD(points, hopsAt) {
  const pts = tidy(points);
  if (pts.length < 2) return '';
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  let at = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    if (!next) {
      d += run(at, p, hopsAt);
      break;
    }
    const r = Math.min(CORNER, len(pts[i - 1], p) / 2, len(p, next) / 2);
    const before = toward(p, pts[i - 1], r);
    const after = toward(p, next, r);
    d += run(at, before, hopsAt);
    d += ` Q${r1(p[0])} ${r1(p[1])} ${r1(after[0])} ${r1(after[1])}`;
    at = after;
  }
  return d;
}

const guessMark = (x, y) => `<g class="guess-mark" transform="translate(${r1(x)}, ${r1(y)})"><circle r="11"></circle><text dy="4.5" text-anchor="middle">?</text><title>This link is a guess</title></g>`;

// Draws everything into an svg group. highlight: the person whose lines are teal.
export function drawLines(layer, { families, couples }, { highlight = null, cardH = 72 } = {}) {
  const hl = highlight == null ? null : String(highlight);
  nudge(families);
  for (const f of families) {
    measure(f);
    f.y = f.top + (f.frac ?? 0.5) * (f.kidTop - f.top);
  }
  // Every up and down line, so side to side lines know what they cross.
  const downs = [];
  for (const f of families) {
    for (const t of f.from) downs.push({ f, x: t.x, y0: t.y, y1: f.y });
    for (const k of f.kids) downs.push({ f, x: k.x, y0: f.y, y1: k.y });
  }
  const hopsFor = (f) => (y) => downs.filter((v) => v.f !== f && v.y0 < y - 2 && v.y1 > y + 2).map((v) => v.x);

  const base = [];
  const dots = [];
  const lit = [];
  const marks = [];
  for (const f of families) {
    const hops = hopsFor(f);
    const one = f.from.length === 1;
    const mine = hl !== null && f.parents.some((p) => String(p) === hl);
    const trunks = one ? [] : f.from.map((t) => pathD([[t.x, t.y], [t.x, f.y], [f.ax, f.y]], hops));
    for (const d of trunks) base.push(`<path class="link" d="${d}"></path>`);
    let litTrunks = mine;
    for (const k of f.kids) {
      const pts = one ? [[f.ax, f.from[0].y], [f.ax, f.y], [k.x, f.y], [k.x, k.y]] : [[f.ax, f.y], [k.x, f.y], [k.x, k.y]];
      const d = pathD(pts, hops);
      const cls = `link${k.guess ? ' link-guess' : ''}`;
      base.push(`<path class="${cls}" d="${d}"></path>`);
      if (mine || String(k.id) === hl) {
        lit.push(`<path class="${cls} link-hl" d="${d}"></path>`);
        litTrunks = true;
      }
      if (k.guess) marks.push(guessMark(k.x, (f.y + k.y - cardH / 2) / 2));
    }
    if (litTrunks) for (const d of trunks) lit.push(`<path class="link link-hl" d="${d}"></path>`);
    // Dots where a child's line leaves the middle of a run, so it reads as a split.
    const left = f.kids.filter((k) => k.x < f.ax - 1).sort((a, b) => b.x - a.x);
    const right = f.kids.filter((k) => k.x > f.ax + 1).sort((a, b) => a.x - b.x);
    const middle = f.kids.some((k) => Math.abs(k.x - f.ax) <= 1);
    if (one && ((left.length && right.length) || (middle && (left.length || right.length)))) dots.push([f.ax, f.y]);
    for (const side of [left, right]) side.slice(0, -1).forEach((k) => dots.push([k.x, f.y]));
  }
  for (const c of couples) {
    const cls = `link${c.guess ? ' link-guess' : ''}${c.ex ? ' link-ex' : ''}`;
    base.unshift(`<path class="${cls}" d="${c.d}"></path>`);
    if (hl !== null && c.ids.some((id) => String(id) === hl)) lit.push(`<path class="${cls} link-hl" d="${c.d}"></path>`);
    if (c.guess && c.mark) marks.push(guessMark(c.mark.x, c.mark.y));
  }
  layer.innerHTML = base.join('')
    + dots.map(([x, y]) => `<circle class="link-dot" cx="${r1(x)}" cy="${r1(y)}" r="${DOT}"></circle>`).join('')
    + lit.join('')
    + marks.join('');
}
