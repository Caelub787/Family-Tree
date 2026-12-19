// The "Everyone" tree: the whole family as it really is, not only one
// person's parents and children. Aunts, uncles, cousins, step parents,
// second marriages and in laws all get a spot, one row per generation,
// with partners side by side and children under their parents.
import { planLanes, drawLines, lineFocus } from './treelines.js';

const CW = 200; // card width
const SLOT = CW + 40; // from one partner's card to the next
const GAP_SIBS = 36; // between brothers and sisters
const GAP_OTHERS = 90; // between different families
const ROW = 190; // from one generation to the next
const ISLAND_GAP = 320; // between groups that aren't linked at all

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

/* ---------- Working out where everyone goes ---------- */

function index(people) {
  const P = new Map();
  for (const p of people) P.set(p.id, p);
  const ok = (ids) => (ids || []).filter((id) => P.has(id));
  const out = new Map();
  for (const p of people) {
    out.set(p.id, {
      id: p.id,
      parents: ok(p.rels.parents),
      spouses: [...new Set(ok(p.rels.spouses))],
      children: ok(p.rels.children),
      year: p.data.birth_year ?? null,
    });
  }
  return out;
}

// Groups of people linked to each other in any way. The chosen person's group first.
function groups(G, mainId) {
  const seen = new Set();
  const out = [];
  const starts = [mainId, ...G.keys()];
  for (const start of starts) {
    if (!G.has(start) || seen.has(start)) continue;
    const list = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.shift();
      list.push(id);
      const n = G.get(id);
      for (const o of [...n.spouses, ...n.parents, ...n.children]) {
        if (!seen.has(o)) {
          seen.add(o);
          queue.push(o);
        }
      }
    }
    out.push(list);
  }
  const [first, ...rest] = out;
  rest.sort((a, b) => b.length - a.length);
  return first ? [first, ...rest] : [];
}

// Which row each person goes on. Partners share a row, children go one below.
function generations(G, list) {
  const gen = new Map([[list[0], 0]]);
  const queue = [list[0]];
  while (queue.length) {
    const id = queue.shift();
    const g = gen.get(id);
    const n = G.get(id);
    const visit = (o, v) => {
      if (!gen.has(o)) {
        gen.set(o, v);
        queue.push(o);
      }
    };
    n.spouses.forEach((o) => visit(o, g));
    n.parents.forEach((o) => visit(o, g - 1));
    n.children.forEach((o) => visit(o, g + 1));
  }
  // Children always sit below their parents.
  const push = () => {
    for (let pass = 0; pass < list.length; pass++) {
      let changed = false;
      for (const id of list) {
        for (const c of G.get(id).children) {
          if (gen.get(c) <= gen.get(id)) {
            gen.set(c, gen.get(id) + 1);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };
  push();
  // Someone who married in, with no parents on the tree, moves to their partner's row.
  for (const id of list) {
    const n = G.get(id);
    if (n.parents.length) continue;
    const partner = n.spouses.find((s) => gen.get(s) !== gen.get(id));
    if (partner === undefined) continue;
    const g = gen.get(partner);
    if (n.children.every((c) => gen.get(c) > g)) gen.set(id, g);
  }
  push();
  const low = Math.min(...gen.values());
  for (const [id, g] of gen) gen.set(id, g - low);
  return gen;
}

// Partners in the same row stand together. Someone with several partners goes
// in the middle (like Nana between Grandpa and her second husband).
function arrange(G, group) {
  if (group.length <= 2) return group;
  const inGroup = new Set(group);
  const deg = (id) => G.get(id).spouses.filter((s) => inGroup.has(s)).length;
  const ends = group.filter((id) => deg(id) === 1);
  if (group.every((id) => deg(id) <= 2) && ends.length === 2) {
    const out = [];
    const seen = new Set();
    let cur = ends[0];
    while (cur !== undefined) {
      out.push(cur);
      seen.add(cur);
      cur = G.get(cur).spouses.find((s) => inGroup.has(s) && !seen.has(s));
    }
    if (out.length === group.length) return out;
  }
  const center = group.reduce((a, b) => (deg(b) > deg(a) ? b : a));
  const others = group.filter((id) => id !== center);
  const left = [];
  const right = [];
  others.forEach((o, i) => (i % 2 ? left.unshift(o) : right.push(o)));
  return [...left, center, ...right];
}

function layoutGroup(G, list) {
  const gen = generations(G, list);
  const order = new Map(list.map((id, i) => [id, i]));

  // Blocks: a person and their partners in the same row.
  const blockOf = new Map();
  const blocks = [];
  for (const id of list) {
    if (blockOf.has(id)) continue;
    const group = [];
    const queue = [id];
    const seen = new Set([id]);
    while (queue.length) {
      const x = queue.shift();
      group.push(x);
      for (const s of G.get(x).spouses) {
        if (gen.get(s) === gen.get(x) && !seen.has(s)) {
          seen.add(s);
          queue.push(s);
        }
      }
    }
    const b = { members: arrange(G, group), gen: gen.get(id), x: 0, want: 0, weight: 1 };
    b.width = (b.members.length - 1) * SLOT + CW;
    b.members.forEach((m) => blockOf.set(m, b));
    blocks.push(b);
  }
  const offset = (b, id) => (b.members.indexOf(id) - (b.members.length - 1) / 2) * SLOT;
  const xOf = (id) => {
    const b = blockOf.get(id);
    return b.x + offset(b, id);
  };

  // Unions: the parents a child came from.
  const unions = new Map();
  const childUnion = new Map();
  for (const id of list) {
    const ps = G.get(id).parents;
    if (!ps.length) continue;
    const key = [...ps].sort().join('|');
    if (!unions.has(key)) unions.set(key, { key, parents: ps, children: [] });
    unions.get(key).children.push(id);
    childUnion.set(id, unions.get(key));
  }
  const parentUnions = new Map();
  for (const u of unions.values()) {
    u.children.sort((a, b) => (G.get(a).year ?? 9999) - (G.get(b).year ?? 9999));
    for (const p of u.parents) {
      if (!parentUnions.has(p)) parentUnions.set(p, []);
      parentUnions.get(p).push(u);
    }
  }
  const unionX = (u) => mean(u.parents.map(xOf));

  // Rows, in a first order that keeps close family near each other.
  const rows = new Map();
  for (const b of blocks) {
    if (!rows.has(b.gen)) rows.set(b.gen, []);
    rows.get(b.gen).push(b);
  }
  const gens = [...rows.keys()].sort((a, b) => a - b);
  const firstSeen = (b) => Math.min(...b.members.map((m) => order.get(m)));
  for (const g of gens) rows.get(g).sort((a, b) => firstSeen(a) - firstSeen(b));

  const siblingsOf = (a, b) => a.members.some((m) => childUnion.has(m)
    && b.members.some((n) => childUnion.get(n) === childUnion.get(m)));
  const gapBetween = (a, b) => (siblingsOf(a, b) ? GAP_SIBS : GAP_OTHERS);

  // Puts a row's blocks as close to where they want to be as they can go
  // without overlapping, keeping their order.
  const pack = (row) => {
    if (!row.length) return;
    const o = [0];
    for (let i = 1; i < row.length; i++) o[i] = o[i - 1] + (row[i - 1].width + row[i].width) / 2 + gapBetween(row[i - 1], row[i]);
    const stack = [];
    row.forEach((b, i) => {
      let cur = { mean: b.want - o[i], w: b.weight, start: i, end: i };
      while (stack.length && stack[stack.length - 1].mean > cur.mean) {
        const prev = stack.pop();
        cur = {
          mean: (prev.mean * prev.w + cur.mean * cur.w) / (prev.w + cur.w), w: prev.w + cur.w, start: prev.start, end: cur.end,
        };
      }
      stack.push(cur);
    });
    for (const s of stack) for (let i = s.start; i <= s.end; i++) row[i].x = s.mean + o[i];
  };
  for (const g of gens) {
    const row = rows.get(g);
    row.forEach((b) => { b.want = 0; b.weight = 1; });
    pack(row);
  }

  // A partner order that lines people up with their parents (or children) better.
  const spread = (b, wantOf) => {
    const vals = [];
    b.members.forEach((m, i) => {
      const w = wantOf(m);
      if (w !== null) vals.push(w - (i - (b.members.length - 1) / 2) * SLOT);
    });
    if (vals.length < 2) return 0;
    const avg = mean(vals);
    return vals.reduce((s, v) => s + (v - avg) ** 2, 0);
  };
  const maybeFlip = (b, wantOf) => {
    if (b.members.length < 2) return;
    const before = spread(b, wantOf);
    b.members.reverse();
    if (spread(b, wantOf) >= before) b.members.reverse();
  };

  // Line each row up under its parents.
  const down = (g, reorder) => {
    const row = rows.get(g);
    const parentsX = (m) => {
      const u = childUnion.get(m);
      return u && u.parents.every((p) => gen.get(p) < g) ? unionX(u) : null;
    };
    for (const b of row) {
      maybeFlip(b, parentsX);
      const vals = [];
      b.members.forEach((m) => {
        const w = parentsX(m);
        if (w !== null) vals.push(w - offset(b, m));
      });
      b.want = vals.length ? mean(vals) : b.x;
      b.weight = vals.length ? vals.length : 0.25;
    }
    if (reorder) row.sort((a, b) => a.want - b.want);
    pack(row);
  };
  // Center each row over its children.
  const up = (g, reorder) => {
    const row = rows.get(g);
    const kidsX = (m) => {
      const list2 = (parentUnions.get(m) || []).filter((u) => u.children.some((c) => gen.get(c) > g));
      if (!list2.length) return null;
      return mean(list2.map((u) => mean(u.children.map(xOf)) - (unionX(u) - xOf(m))));
    };
    for (const b of row) {
      maybeFlip(b, kidsX);
      const shifts = [];
      for (const m of b.members) {
        for (const u of parentUnions.get(m) || []) {
          const kids = u.children.filter((c) => gen.get(c) > g);
          if (kids.length) shifts.push(mean(kids.map(xOf)) - unionX(u));
        }
      }
      b.want = b.x + (shifts.length ? mean(shifts) : 0);
      b.weight = shifts.length ? shifts.length : 0.25;
    }
    if (reorder) row.sort((a, b) => a.want - b.want);
    pack(row);
  };
  for (let it = 0; it < 16; it++) {
    const reorder = it < 10;
    for (const g of gens.slice(1)) down(g, reorder);
    for (const g of gens.slice(0, -1).reverse()) up(g, reorder);
  }
  for (const g of gens.slice(1)) down(g, false);

  const nodes = new Map();
  for (const b of blocks) {
    b.members.forEach((m, i) => nodes.set(m, {
      id: m, x: xOf(m), y: b.gen * ROW, gen: b.gen, block: b, slot: i,
    }));
  }
  return { nodes, unions: [...unions.values()] };
}

export function layoutFamily(people, mainId) {
  const G = index(people);
  const nodes = new Map();
  const unions = [];
  let right = null;
  for (const list of groups(G, mainId)) {
    const part = layoutGroup(G, list);
    const xs = [...part.nodes.values()].map((n) => n.x);
    const shift = right === null ? 0 : right + ISLAND_GAP - Math.min(...xs);
    for (const n of part.nodes.values()) {
      n.x += shift;
      nodes.set(n.id, n);
    }
    unions.push(...part.unions);
    right = Math.max(...xs) + shift;
  }
  // Keep the chosen person's row at the same height across updates.
  const main = nodes.get(mainId);
  if (main) {
    const dy = main.y;
    const dx = main.x;
    for (const n of nodes.values()) {
      n.y -= dy;
      n.x -= dx;
    }
  }
  return { G, nodes, unions };
}

/* ---------- Drawing it ---------- */

const SVGNS = 'http://www.w3.org/2000/svg';
// What lines to draw, for treelines.js.
function linesModel(people, layout) {
  const { nodes, unions } = layout;
  const byId = new Map(people.map((p) => [p.id, p]));
  const couples = [];
  const done = new Set();
  for (const n of nodes.values()) {
    const p = byId.get(n.id);
    for (const s of p.rels.spouses) {
      const o = nodes.get(s);
      if (!o) continue;
      const key = [n.id, s].sort().join('|');
      if (done.has(key)) continue;
      done.add(key);
      const guess = (p.data.guess_spouses || []).map(String).includes(String(s));
      const ex = (p.data.ex_spouses || []).map(String).includes(String(s));
      const [a, b] = n.x <= o.x ? [n, o] : [o, n];
      let d;
      let mark;
      if (a.block === b.block && Math.abs(a.slot - b.slot) === 1) {
        d = `M ${a.x + CW / 2} ${a.y} H ${b.x - CW / 2}`;
        mark = { x: (a.x + b.x) / 2, y: a.y };
      } else if (a.y === b.y) {
        // Not standing next to each other: an arch over the cards in between.
        const top = a.y - 58;
        d = `M ${a.x} ${a.y - 36} C ${a.x} ${top - 30}, ${b.x} ${top - 30}, ${b.x} ${b.y - 36}`;
        mark = { x: (a.x + b.x) / 2, y: top - 22 };
      } else {
        const my = (a.y + b.y) / 2;
        d = `M ${a.x} ${a.y} C ${a.x} ${my}, ${b.x} ${my}, ${b.x} ${b.y}`;
        mark = { x: (a.x + b.x) / 2, y: my };
      }
      couples.push({ ids: [n.id, s], d, guess, ex, mark });
    }
  }

  const families = [];
  for (const u of unions) {
    const ps = u.parents.map((x) => nodes.get(x));
    if (ps.some((x) => !x)) continue;
    const kids = u.children.map((c) => nodes.get(c)).filter(Boolean);
    if (!kids.length) continue;
    const together = ps.length === 2 && ps[0].block === ps[1].block && Math.abs(ps[0].slot - ps[1].slot) === 1;
    const tops = ps.length === 1 || together
      ? [{ x: mean(ps.map((x) => x.x)), y: Math.max(...ps.map((x) => x.y)) }]
      : ps.map((x) => ({ x: x.x, y: x.y }));
    families.push({
      parents: u.parents,
      tops,
      kids: kids.map((c) => {
        const guessed = (byId.get(c.id).data.guess_parents || []).map(String);
        return { id: c.id, x: c.x, y: c.y, guess: u.parents.some((x) => guessed.includes(String(x))) };
      }),
    });
  }
  return { families, couples };
}

const cardHeight = (el) => Math.max(72, ...[...el.querySelectorAll('.card-inner')].slice(0, 200).map((c) => c.offsetHeight));

// el: the box to draw in. cardHtml(datum) makes a card the same way the other view does.
export function createFamilyGraph(el, people, { mainId, cardHtml, onPick }) {
  const d3 = window.d3;
  el.replaceChildren();
  el.classList.add('fg');
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'fg-svg');
  const view = document.createElementNS(SVGNS, 'g');
  view.setAttribute('class', 'tl');
  svg.appendChild(view);
  const cards = document.createElement('div');
  cards.className = 'fg-cards';
  el.append(svg, cards);

  let layout = null;
  let current = people;
  let main = String(mainId);
  // The layout is built around this person and stays the same when someone
  // else is tapped, so the tree doesn't rearrange itself under your finger.
  let anchor = main;
  let transform = d3.zoomIdentity;

  const apply = (t) => {
    transform = t;
    view.setAttribute('transform', t.toString());
    cards.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
  };
  // No limit on zooming in or out, the same as the main tree view.
  const zoom = d3.zoom().scaleExtent([0, Infinity]).on('zoom', (e) => apply(e.transform));
  const sel = d3.select(el);
  sel.call(zoom).on('dblclick.zoom', null);

  let lines = null;
  let cardH = 72;
  // Whose lines are drawn in teal: whoever the mouse is over, or else the chosen person.
  let hover = null;
  const paintLines = (opts) => {
    if (lines) drawLines(view, lines, { highlight: hover ?? main, cardH, ...opts });
  };
  // Point at or tap a line to light up that family.
  const focus = lineFocus({
    el,
    layer: () => view,
    cards: () => [...cards.children].map((node) => ({ node, id: node.dataset.id })),
    isCard: (t) => !!t.closest?.('.fg-card'),
  });

  const draw = () => {
    if (!current.some((p) => p.id === anchor)) anchor = current.some((p) => p.id === main) ? main : current[0]?.id;
    layout = layoutFamily(current, anchor);
    const html = [];
    for (const p of current) {
      const n = layout.nodes.get(p.id);
      if (!n) continue;
      html.push(`<div class="fg-card${p.id === main ? ' is-main' : ''}" data-id="${p.id}" role="button" tabindex="0"
        style="left:${n.x}px;top:${n.y}px">${cardHtml({ data: p })}</div>`);
    }
    cards.innerHTML = html.join('');
    cardH = cardHeight(cards);
    lines = linesModel(current, layout);
    planLanes(lines.families, cardH);
    paintLines();
    focus.refresh();
  };

  el.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const id = e.target.closest?.('.fg-card')?.dataset.id ?? null;
    if (id !== hover) {
      hover = id;
      paintLines({ animate: id !== null });
    }
  });
  el.addEventListener('pointerleave', () => {
    if (hover === null) return;
    hover = null;
    paintLines();
  });

  el.addEventListener('click', (e) => {
    const card = e.target.closest('.fg-card');
    if (card) onPick?.(card.dataset.id);
  });
  el.addEventListener('keydown', (e) => {
    const card = e.target.closest?.('.fg-card');
    if (card && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onPick?.(card.dataset.id);
    }
  });

  draw();

  return {
    // New data from the server (someone changed something). Keeps the view where it is.
    update(list) {
      current = list;
      if (!list.some((p) => p.id === main)) main = list[0]?.id;
      draw();
    },
    setMain(id) {
      main = String(id);
      cards.querySelectorAll('.fg-card').forEach((c) => c.classList.toggle('is-main', c.dataset.id === main));
      focus.clear();
      paintLines({ animate: true });
    },
    // area: the part of the screen not covered by the search box or the open panel.
    centerOn(id, { top = 64, bottom, right, scale, time = 600 } = {}) {
      const n = layout?.nodes.get(String(id));
      if (!n) return;
      const rect = el.getBoundingClientRect();
      const k = scale ?? transform.k;
      const cx = (right ?? rect.width) / 2;
      const cy = top + ((bottom ?? rect.height) - top) / 2;
      const t = d3.zoomIdentity.translate(cx - n.x * k, cy - n.y * k).scale(k);
      if (time) sel.transition().duration(time).call(zoom.transform, t);
      else sel.call(zoom.transform, t);
    },
    zoomBy(amount) {
      sel.transition().duration(250).call(zoom.scaleBy, amount);
    },
    get scale() {
      return transform.k;
    },
    get size() {
      return layout ? layout.nodes.size : 0;
    },
  };
}
