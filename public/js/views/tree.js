import { api } from '../api.js';
import { state, isEditor, isFamily, canUseAI, me, needsPlacing, canChange } from '../app.js';
import {
  html, esc, setHTML, $, $$, personPicker, avatar, docCard, showError, renderRichText, icon, tint, isPhone, cap,
} from '../ui.js';
import { editPersonModal, addRelativeModal, partnerLabel, partnersHeading } from '../forms.js';
import { profilePhotoModal } from '../photo.js';
import { createFamilyGraph } from '../familygraph.js';
import { planLanes, drawLines, lineFocus } from '../treelines.js';
import { afterLeaving } from '../motion.js';
import {
  canPickViewer, canPickSelf, pickedViewer, setViewer, whoAreYouModal, chooseViewer, clearViewer, viewerNudgeHidden, hideViewerNudge,
} from '../viewer.js';

let chart = null;
// The "Everyone" view, when it's on instead of the usual one.
let graph = null;
let graphMain = null;
const MODE_KEY = 'tree-mode';
const showEveryone = () => localStorage.getItem(MODE_KEY) === 'all';
// Whose card is open in the side panel, so live updates can refresh it.
let panelId = null;
// The lines on the usual view. The chart library's own lines are hidden and
// these are drawn in their place, so every family gets its own lane, crossings
// leave a small break and the chosen person's lines are teal (see treelines.js).
const lines = { refs: null, start: new Map(), prev: new Map(), timer: null, hover: null, main: null, cardH: 72, focus: null };
const SVGNS = 'http://www.w3.org/2000/svg';
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const hasId = (list, id) => (list || []).map(String).includes(String(id));
const infoOf = (n) => n.data.data || {};

let cardSpacing = 250;

function lineLayer() {
  const svg = chart.svg;
  let layer = svg.querySelector('g.tl');
  if (!layer) {
    layer = document.createElementNS(SVGNS, 'g');
    layer.setAttribute('class', 'tl');
    svg.querySelector('.links_view').after(layer);
  }
  return layer;
}

// The families and couples the chart is showing, pointing at its cards.
function chartRefs(tree) {
  const families = new Map();
  const family = (parents, from, dx) => {
    const key = parents.map((p) => p.tid).sort().join('|');
    if (!families.has(key)) families.set(key, { parents: parents.map((p) => p.data.id), from, dx, kids: [] });
    return families.get(key);
  };
  const couples = new Map();
  const couple = (a, b) => {
    const key = [a.tid, b.tid].sort().join('|');
    if (couples.has(key)) return;
    const ia = infoOf(a);
    const ib = infoOf(b);
    couples.set(key, {
      a,
      b,
      guess: hasId(ia.guess_spouses, b.data.id) || hasId(ib.guess_spouses, a.data.id),
      ex: hasId(ia.ex_spouses, b.data.id) || hasId(ib.ex_spouses, a.data.id),
    });
  };
  for (const d of tree.data) {
    // Up to their parents (and the brothers and sisters of the chosen person).
    if (d.parents?.length) {
      const ps = d.parents;
      const ax = mean(ps.map((p) => p.x));
      family(ps, ps[0], ax - ps[0].x).kids.push({ node: d, guess: ps.some((p) => hasId(infoOf(d).guess_parents, p.data.id)) });
    }
    // Down to their children, from the middle of the couple they had them with.
    if (!d.is_ancestry && d.children?.length) {
      for (const c of d.children) {
        const other = (d.spouses || []).find((sp) => c.data.rels.parents.includes(sp.data.id));
        const ps = other ? [d, other] : [d];
        const ax = other ? (Number.isFinite(other.sx) ? other.sx : (d.x + other.x) / 2) : d.x;
        family(ps, d, ax - d.x).kids.push({ node: c, guess: ps.some((p) => hasId(infoOf(c).guess_parents, p.data.id)) });
      }
    }
    for (const sp of d.spouses || []) couple(d, sp);
    if (d.coparent) couple(d, d.coparent);
  }
  return { families: [...families.values()], couples: [...couples.values()] };
}

// Where every line is at step t (0 to 1) of the cards sliding into place.
// t can also be a function giving each card its own step (the first drawing,
// where the cards come in one generation after another).
function linesAt(t) {
  const { refs, start } = lines;
  const pos = (n) => {
    const s = start.get(n) || n;
    const k = typeof t === 'function' ? t(n) : t;
    return { x: s.x + (n.x - s.x) * k, y: s.y + (n.y - s.y) * k };
  };
  const families = refs.families.map((f, i) => {
    const o = pos(f.from);
    return {
      parents: f.parents,
      tops: [{ x: o.x + f.dx, y: o.y }],
      kids: f.kids.map((k) => ({ id: k.node.data.id, ...pos(k.node), guess: k.guess })),
      frac: refs.fracs?.[i],
      tint: refs.tints?.[i],
    };
  });
  const partners = (n) => n.data.rels.spouses?.length || 0;
  const couples = refs.couples.map((c) => {
    const a = pos(c.a);
    const b = pos(c.b);
    // The "?" goes in the gap next to the guessed partner. With two or more
    // partners the middle of the line can sit behind someone else's card.
    const [leaf, hub] = partners(c.b) <= partners(c.a) ? [b, a] : [a, b];
    const half = Math.min(Math.abs(leaf.x - hub.x) / 2, cardSpacing / 2);
    return {
      ids: [c.a.data.id, c.b.data.id],
      d: `M ${a.x} ${a.y} L ${b.x} ${b.y}`,
      guess: c.guess,
      ex: c.ex,
      mark: { x: leaf.x - Math.sign(leaf.x - hub.x) * half, y: a.y },
    };
  });
  return { families, couples };
}

function paintLines(t = 1, opts = {}) {
  if (!chart || !lines.refs) return;
  drawLines(lineLayer(), linesAt(t), { highlight: lines.hover ?? lines.main, cardH: lines.cardH, ...opts });
}

// On the first drawing the cards come in one generation after another. This
// is when each card starts moving (the same sum the tree library uses), so the
// lines can grow out right along with them.
function introDelay(tree, up, d, time) {
  const level = time * 0.4;
  let delay = d.depth * level;
  if ((d.depth !== 0 || d.spouse) && !d.is_ancestry) delay += up * level + (d.spouse ? level : 0) + d.depth * level;
  return delay;
}

const TRANSITION = 600;
// The first time the tree opens it plays the welcome; coming back to it is quicker.
const INTRO_FIRST = 450;
const INTRO_AGAIN = 250;
let introPlayed = false;

function drawChartLines({ initial = false, transition_time: time = TRANSITION } = {}) {
  if (!chart) return;
  const tree = chart.store.getTree();
  if (!tree?.data?.length) return;
  lines.refs = chartRefs(tree);
  lines.main = tree.data.find((d) => d.data.main)?.data.id ?? null;
  const from = (n) => (Number.isFinite(n._x) ? { x: n._x, y: n._y } : { x: n.x, y: n.y });
  lines.start = new Map(tree.data.map((n) => [n, (!initial && lines.prev.get(n.tid)) || from(n)]));
  lines.prev = new Map(tree.data.map((n) => [n.tid, { x: n.x, y: n.y }]));
  const box = $('#FamilyChart');
  lines.cardH = Math.max(72, ...[...(box?.querySelectorAll('.card-inner') || [])].slice(0, 200).map((c) => c.offsetHeight));
  const final = linesAt(1);
  planLanes(final.families, lines.cardH);
  lines.refs.fracs = final.families.map((f) => f.frac);
  lines.refs.tints = final.families.map((f) => f.tint);
  lines.timer?.stop();
  lines.timer = null;
  const layer = lineLayer();
  const ease = window.d3.easeCubic;
  let total = time;
  let step = (elapsed) => ease(Math.min(1, elapsed / time));
  layer.style.transition = 'none';
  layer.style.opacity = '1';
  if (initial) {
    // Each card has its own start, so each line follows its own cards.
    const up = Math.max(0, ...tree.data.map((d) => (d.is_ancestry ? d.depth : 0)));
    const delays = new Map(tree.data.map((n) => [n, introDelay(tree, up, n, time)]));
    total = Math.max(0, ...delays.values()) + time;
    step = (elapsed) => (n) => ease(Math.min(1, Math.max(0, (elapsed - delays.get(n)) / time)));
    // A quick fade so nothing shows before the first cards do.
    layer.style.opacity = '0';
    requestAnimationFrame(() => {
      layer.style.transition = `opacity ${Math.round(time * 0.8)}ms ease-out`;
      layer.style.opacity = '1';
    });
  }
  const timer = window.d3.timer((elapsed) => {
    const done = elapsed >= total;
    try {
      // The teal lines wait for the cards to stop, then draw themselves in.
      paintLines(done ? 1 : step(elapsed), done ? { animate: true } : { lit: false });
    } finally {
      if (done || lines.timer !== timer) timer.stop();
      if (done && lines.timer === timer) lines.timer = null;
    }
  });
  lines.timer = timer;
}

function updateTree(opts = {}) {
  chart.updateTree(opts);
  lines.focus?.clear();
  drawChartLines(opts);
}

function initials(name) {
  return String(name || '?').split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
}

function cardHtml(d) {
  const p = d.data.data;
  return `
    <div class="card-inner tcard ${p.me ? 'tcard-me' : ''}">
      ${p.me ? '<span class="tcard-you">You</span>' : ''}
      <div class="tcard-photo ${p.avatar ? '' : tint(p.name)}">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : `<span>${esc(initials(p.name))}</span>`}</div>
      <div class="tcard-text">
        <div class="tcard-name">${esc(p.name)}</div>
        <div class="tcard-dates">${esc(p.life_span || '')}</div>
        ${p.rel ? `<div class="tcard-rel" title="${esc(p.rel)}">${esc(p.rel)}</div>` : ''}
      </div>
    </div>`;
}

// The part of the tree you can see, clear of the search box at the top and the open panel.
function openArea(el) {
  const rect = el.getBoundingClientRect();
  const top = 64;
  let bottom = rect.height;
  let right = rect.width;
  const panel = $('#person-panel');
  if (panel && !panel.hidden && !panel.classList.contains('leaving')) {
    // offsetTop and offsetLeft ignore the slide in animation, so this is where the panel ends up.
    if (isPhone()) bottom = Math.max(top + 90, panel.offsetTop);
    else right = panel.offsetLeft;
  }
  return { top, bottom, right };
}

// Moves the view so the chosen person sits in the middle, at a size that is easy to read.
function centerOnMain(time = 600) {
  if (graph) {
    const el = $('#FamilyChart');
    if (!el || !graphMain) return;
    const k = isPhone() ? 0.7 : Math.min(1, Math.max(graph.scale, 0.75));
    graph.centerOn(graphMain, { ...openArea(el), scale: k, time });
    return;
  }
  if (!chart) return;
  const svg = chart.svg;
  const el = svg.__zoomObj ? svg : svg.parentNode;
  const zoom = el.__zoomObj;
  const main = chart.store.getTree().data[0];
  if (!zoom || !main) return;
  const rect = svg.getBoundingClientRect();
  const current = window.d3.zoomTransform(el).k;
  const k = isPhone() ? 0.9 : Math.min(1, Math.max(current, 0.75));
  // Keep the person clear of the search box at the top and the open panel.
  const top = 64;
  let bottom = rect.height;
  let right = rect.width;
  const panel = $('#person-panel');
  if (panel && !panel.hidden && !panel.classList.contains('leaving')) {
    // offsetTop and offsetLeft ignore the slide in animation, so this is where the panel ends up.
    if (isPhone()) bottom = Math.max(top + 90, panel.offsetTop);
    else right = panel.offsetLeft;
  }
  const x = right / 2 - main.x * k;
  const y = (top + bottom) / 2 - main.y * k;
  window.d3.select(el).transition().duration(time).call(zoom.transform, window.d3.zoomIdentity.translate(x, y).scale(k));
}

function zoomBy(amount) {
  if (graph) graph.zoomBy(amount);
  else if (chart) window.f3.handlers.manualZoom({ amount, svg: chart.svg, transition_time: 250 });
}

export async function render(app, { query }) {
  const { people, me: meId } = await api.get('/api/tree');
  const s = state.settings;
  // A visitor's pick of who they are points at someone who was deleted.
  if (pickedViewer() && !meId) setViewer(null);

  if (!people.length) {
    setHTML(app, html`
      <div class="page narrow">
        <div class="empty-hero">
          <img src="/img/icon.svg" alt="">
          <h1>${s.site_title}</h1>
          ${s.site_intro ? renderRichText(s.site_intro) : ''}
        </div>
        <div class="card">
          <h2>The family tree is empty</h2>
          ${canChange()
            ? html`<p>Start with one person, like Nana, or with yourself. Then add parents, children and partners from their card.
                ${isEditor() ? html`If someone already has a tree on Ancestry or FamilySearch, you can bring it in from <a href="#/settings">Settings</a> as a GEDCOM file.` : ''}</p>
                <div class="stack">
                  ${me() ? html`<a class="btn btn-clay btn-block btn-big" href="#/place">Add myself first</a>` : ''}
                  <button class="btn btn-primary btn-block btn-big" id="add-first">Add the first person</button>
                </div>`
            : html`<p>Nothing has been added yet. If you are family, <a href="#/login">sign in or join</a> to start building it.</p>`}
        </div>
      </div>`);
    const btn = $('#add-first');
    if (btn) btn.onclick = () => editPersonModal(null, { onSaved: (id) => { location.hash = `#/?person=${id}`; } });
    return;
  }

  const ids = new Set(people.map((p) => p.id));
  const wanted = query.get('person') || sessionStorage.getItem('tree-main') || (meId ? String(meId) : '') || String(s.root_person_id || '');
  const mainId = ids.has(wanted) ? wanted : (ids.has(String(s.root_person_id)) ? String(s.root_person_id) : people[0].id);

  const everyone = showEveryone();
  setHTML(app, html`
    <div class="tree-page">
      <div class="tree-top">
        <div class="tree-search" id="tree-search"></div>
        <button type="button" class="tree-mode ${everyone ? 'on' : ''}" id="tree-mode" aria-pressed="${everyone ? 'true' : 'false'}"
          title="${everyone ? 'Showing the whole family. Tap to show just one person\'s direct line.' : 'Show the whole family: aunts, uncles, cousins, step parents and everyone else'}">
          ${icon('people')}<span>Everyone</span></button>
      </div>
      ${needsPlacing() ? html`<a class="tree-banner" href="#/place">${icon('userPlus')}<span>Add yourself to the tree to see how everyone is related to you</span>${icon('right')}</a>` : ''}
      ${canPickViewer() && !meId && !viewerNudgeHidden() ? html`<div class="tree-banner tree-banner-pick">
        <button type="button" class="tree-banner-main" id="who-are-you">${icon('user')}<span>Who are you? Pick yourself to see how everyone is related to you</span></button>
        <button type="button" class="tree-banner-x" id="who-hide" aria-label="Hide this">${icon('x')}</button>
      </div>` : ''}
      <div id="FamilyChart" class="${everyone ? '' : 'f3 '}tree-canvas"></div>
      <div class="tree-controls">
        <button id="zoom-in" aria-label="Zoom in">${icon('plus')}</button>
        <button id="zoom-out" aria-label="Zoom out">${icon('minus')}</button>
        <button id="tree-home" aria-label="Go to the start of the tree" title="Go to the start of the tree">${icon('home')}</button>
        ${meId && ids.has(String(meId)) ? html`<button id="tree-me" class="me-btn" aria-label="Show me" title="Show me">${icon('user')}</button>` : ''}
      </div>
      <aside class="person-panel" id="person-panel" hidden></aside>
    </div>`);

  const phone = isPhone();
  $('#tree-mode').onclick = () => {
    localStorage.setItem(MODE_KEY, showEveryone() ? 'line' : 'all');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  if (everyone) {
    graphMain = mainId;
    graph = createFamilyGraph($('#FamilyChart'), people, {
      mainId,
      cardHtml,
      onPick: (id) => selectPerson(id, { recenter: true }),
    });
    centerOnMain(0);
  } else {
    chart = window.f3.createChart('#FamilyChart', people)
      .setTransitionTime(600)
      .setCardXSpacing(cardSpacing = phone ? 225 : 250)
      .setCardYSpacing(phone ? 125 : 150)
      .setSingleParentEmptyCard(false)
      .setShowSiblingsOfMain(true);
    chart.setCardHtml()
      .setCardInnerHtmlCreator(cardHtml)
      .setOnCardClick((_e, d) => selectPerson(d.data.id, { recenter: true }));
    chart.updateMainId(mainId);
    updateTree({ initial: true, transition_time: introPlayed ? INTRO_AGAIN : INTRO_FIRST });
    introPlayed = true;
    // With a mouse, the lines of whoever you point at turn teal.
    const canvas = $('#FamilyChart');
    canvas.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse' || !chart) return;
      const id = e.target.closest?.('.card_cont')?.__data__?.data?.id ?? null;
      if (id === lines.hover) return;
      lines.hover = id;
      if (!lines.timer) paintLines(1, { animate: id !== null });
    });
    canvas.addEventListener('pointerleave', () => {
      if (lines.hover === null) return;
      lines.hover = null;
      if (!lines.timer) paintLines(1);
    });
    // Point at or tap a line to light up that family.
    lines.focus = lineFocus({
      el: canvas,
      layer: () => (chart ? lineLayer() : null),
      cards: () => [...canvas.querySelectorAll('.card_cont')].map((node) => ({ node, id: node.__data__?.data?.id })),
      isCard: (t) => !!t.closest?.('.card_cont'),
    });
    // Small trees fit nicely on screen. Bigger ones would get too tiny to read, so start zoomed in on one person.
    if (phone || people.length > 14) centerOnMain(0);
  }

  personPicker($('#tree-search'), {
    placeholder: 'Find someone...',
    onPick: (id) => selectPerson(String(id), { recenter: true }),
  });
  $('#zoom-in').onclick = () => zoomBy(1.3);
  $('#zoom-out').onclick = () => zoomBy(1 / 1.3);
  $('#tree-home').onclick = () => {
    const home = String(s.root_person_id || people[0].id);
    selectPerson(ids.has(home) ? home : people[0].id, { recenter: true, openPanel: false });
  };
  const meBtn = $('#tree-me');
  if (meBtn) meBtn.onclick = () => selectPerson(String(meId), { recenter: true });
  const who = $('#who-are-you');
  if (who) who.onclick = () => whoAreYouModal();
  const whoHide = $('#who-hide');
  if (whoHide) {
    whoHide.onclick = () => {
      hideViewerNudge();
      whoHide.closest('.tree-banner').remove();
    };
  }

  if (query.get('person')) showPanel(mainId);

  return () => {
    lines.timer?.stop();
    Object.assign(lines, { refs: null, start: new Map(), prev: new Map(), timer: null, hover: null, main: null, focus: null });
    chart = null;
    graph = null;
    graphMain = null;
    panelId = null;
  };
}

// Someone else changed something. Update the tree in place so the spot you
// scrolled or zoomed to stays put, and refresh the open card quietly.
export function live() {
  if (!chart && !graph) return false;
  (async () => {
    let people;
    try {
      ({ people } = await api.get('/api/tree'));
    } catch {
      return;
    }
    if (!chart && !graph) return;
    if (!people.length) {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      return;
    }
    if (graph) graph.update(people);
    else {
      chart.updateData(people);
      updateTree({ tree_position: 'inherit' });
    }
    const panel = $('#person-panel');
    if (panelId && panel && !panel.hidden) showPanel(panelId, { quiet: true });
  })();
  return true;
}

function selectPerson(id, { recenter = true, openPanel = true } = {}) {
  sessionStorage.setItem('tree-main', id);
  history.replaceState(null, '', `#/?person=${id}`);
  if (graph) {
    graphMain = String(id);
    graph.setMain(id);
    if (recenter && !openPanel) centerOnMain();
  } else if (recenter && chart) {
    chart.updateMainId(id);
    updateTree({ tree_position: 'inherit' });
    centerOnMain();
  }
  if (openPanel) showPanel(id);
  else {
    panelId = null;
    hidePanel();
  }
}

// Slides the panel away, then hides it.
function hidePanel(panel = $('#person-panel')) {
  if (!panel || panel.hidden || panel.classList.contains('leaving')) return;
  panel.classList.remove('opening');
  afterLeaving(panel, 'leaving', 230, () => {
    panel.style.transform = '';
    if (panelId === null) panel.hidden = true;
  });
}

async function refreshTree(focusId) {
  const { people } = await api.get('/api/tree');
  if (graph) {
    graph.update(people);
    if (focusId && people.some((p) => p.id === String(focusId))) {
      graphMain = String(focusId);
      graph.setMain(focusId);
    }
    centerOnMain();
    return;
  }
  if (!chart) return;
  chart.updateData(people);
  if (focusId && people.some((p) => p.id === String(focusId))) chart.updateMainId(String(focusId));
  updateTree({ tree_position: 'inherit' });
  centerOnMain();
}

// On phones, drag the top strip of the panel down to close it.
function dragToClose(panel, grip, onClose) {
  let startY = null;
  let dy = 0;
  grip.onpointerdown = (e) => {
    if (!isPhone() || e.target.closest('button')) return;
    startY = e.clientY;
    dy = 0;
    grip.setPointerCapture(e.pointerId);
    panel.classList.remove('snap');
    panel.classList.add('dragging');
  };
  grip.onpointermove = (e) => {
    if (startY == null) return;
    dy = Math.max(0, e.clientY - startY);
    panel.style.transform = `translateY(${dy}px)`;
  };
  const end = () => {
    if (startY == null) return;
    startY = null;
    if (dy > 70) {
      // Slides on down from where your finger let go.
      onClose();
      panel.classList.remove('dragging');
      return;
    }
    panel.classList.remove('dragging');
    // Not far enough: slide back up.
    panel.classList.add('snap');
    panel.style.transform = '';
    setTimeout(() => panel.classList.remove('snap'), 200);
  };
  grip.onpointerup = end;
  grip.onpointercancel = end;
}

async function showPanel(id, { quiet = false } = {}) {
  const panel = $('#person-panel');
  if (!panel) return;
  panelId = String(id);
  const keepScroll = quiet ? panel.scrollTop : 0;
  if (!quiet) {
    const wasOpen = !panel.hidden && !panel.classList.contains('leaving');
    panel.classList.remove('leaving');
    panel.hidden = false;
    if (!wasOpen) {
      panel.classList.add('opening');
      setTimeout(() => panel.classList.remove('opening'), 480);
    }
    // A rough outline of the card while it loads.
    setHTML(panel, html`<div class="panel-top"><div class="sheet-handle"></div></div>
      <div class="skel-card" aria-label="Loading">
        <div class="skel-row"><span class="skel skel-circle"></span><span class="skel-lines"><span class="skel skel-line w60"></span><span class="skel skel-line w35"></span></span></div>
        <div class="skel-row"><span class="skel skel-btn"></span><span class="skel skel-btn"></span></div>
        <span class="skel skel-line w80"></span><span class="skel skel-line w50"></span>
      </div>`);
  }
  let detail;
  try {
    detail = await api.get(`/api/people/${id}`);
  } catch (err) {
    if (!quiet) showError(err);
    panel.hidden = true;
    panelId = null;
    return;
  }
  // Gone, or the panel moved on to someone else while this was loading.
  if (!$('#person-panel') || panelId !== String(id)) return;
  if (quiet && panel.hidden) return;
  const p = detail.person;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : '');
  const partnerHead = partnersHeading(detail.partners);
  const rel = (label, list, spouses = false) => (list.length
    ? html`<div class="fam-group"><h3>${label}</h3><div class="mini-rels">${list.map((r) => {
      const tag = spouses && partnerHead.each ? cap(partnerLabel(r.sex, r.kind, r.union_end_reason)) : '';
      return html`
        <button class="mini-rel" data-person="${r.id}">${avatar(r, 'sm')}
          <span class="row-text"><span class="row-title">${r.display_name}</span>
          <span class="row-sub">${r.relationship === 'you' ? 'You' : [cap(r.relationship), r.life_span].filter(Boolean).join(' · ')}</span></span>
          ${tag || r.guess ? html`<span class="row-end">${tag ? html`<span class="pill pill-soft">${tag}</span>` : ''}${r.guess ? html`<span class="pill pill-guess" title="${r.guess_note || 'This link is a guess'}">?</span>` : ''}</span>` : ''}
        </button>`;
    })}</div></div>`
    : '');
  const docs = detail.documents;
  const savedLeads = detail.leads.filter((l) => l.status !== 'dismissed');
  const factsHtml = html`${fact('Born', [p.birth_date, p.birth_place].filter(Boolean).join(', '))}
    ${fact('Died', [p.death_date, p.death_place].filter(Boolean).join(', '))}
    ${fact('Buried', p.burial_place)}
    ${fact('Work', p.occupation)}`;
  setHTML(panel, html`
    <div class="panel-top"><div class="sheet-handle"></div>
      <button class="icon-btn panel-close" aria-label="Close">${icon('x')}</button></div>
    <div class="panel-head">
      ${detail.can_edit
        ? html`<button type="button" class="hero-photo small" data-act="photo" aria-label="${p.photo_url ? 'Change' : 'Add'} their photo">${avatar(p, 'lg')}<span class="cam-badge">${icon('camera')}</span></button>`
        : avatar(p, 'lg')}
      <div>
        <h2>${p.full_name}</h2>
        <div class="muted">${p.life_span}</div>
        ${detail.is_me ? html`<span class="pill pill-you">This is you</span>` : detail.relationship ? html`<span class="pill">Your ${detail.relationship}</span>` : ''}
      </div>
    </div>
    ${p.details_hidden
      ? html`<p class="notice small">This person is living, so their details are only shown to signed in family.</p>`
      : html`${String(factsHtml).trim() ? html`<dl class="facts">${factsHtml}</dl>` : ''}
        ${p.bio ? html`<div class="bio-snippet">${renderRichText(p.bio.length > 300 ? `${p.bio.slice(0, 300)}...` : p.bio)}</div>` : ''}`}
    <div class="panel-actions">
      <a class="btn btn-primary btn-small" href="#/person/${p.id}">Open their page</a>
      ${detail.can_edit ? html`<button class="btn btn-small" data-act="edit">${icon('edit')} Edit</button>` : ''}
      ${canChange() ? html`<button class="btn btn-small" data-act="relative">${icon('plus')} Add relative</button>` : ''}
      ${canUseAI() && !p.living ? html`<a class="btn btn-small" href="#/person/${p.id}?research=1">${icon('globe')} Find records</a>` : ''}
    </div>
    ${canPickSelf() ? (detail.is_me
      ? html`<button type="button" class="link-btn viewer-link" data-act="not-me">Not you? Change who you are</button>`
      : html`<button type="button" class="link-btn viewer-link" data-act="is-me">${icon('user')} This is me</button>`) : ''}
    ${rel('Parents', detail.parents)}
    ${rel(partnerHead.heading, detail.partners, true)}
    ${rel('Children', detail.children)}
    ${rel('Brothers and sisters', detail.siblings)}
    <div class="panel-block">
      <div class="section-head"><h3>Papers and photos <span class="count">${docs.length}</span></h3>
        ${docs.length > 6 ? html`<a class="small" href="#/person/${p.id}">See all</a>` : ''}</div>
      ${docs.length
        ? html`<div class="doc-grid doc-grid-small">${docs.slice(0, 6).map((d) => docCard(d, { showPeople: false }))}</div>`
        : html`<p class="muted small">Nothing linked yet.${canChange() ? html` <a href="#/upload?person=${p.id}">Add some</a>` : ''}</p>`}
      ${savedLeads.length ? html`<p class="muted small">${savedLeads.length} possible ${savedLeads.length === 1 ? 'record' : 'records'} found online. <a href="#/person/${p.id}#leads">See them</a></p>` : ''}
    </div>
  `);
  panel.scrollTop = keepScroll;
  if (!quiet) centerOnMain(400);
  const closePanel = () => {
    panelId = null;
    hidePanel(panel);
    centerOnMain(400);
  };
  $('.panel-close', panel).onclick = closePanel;
  dragToClose(panel, $('.panel-top', panel), closePanel);
  $$('[data-person]', panel).forEach((b) => {
    b.onclick = () => selectPerson(b.dataset.person, { recenter: true });
  });
  const edit = $('[data-act=edit]', panel);
  if (edit) edit.onclick = () => editPersonModal(p, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
  const photoBtn = $('[data-act=photo]', panel);
  if (photoBtn) {
    photoBtn.onclick = () => profilePhotoModal(p, { docs: detail.documents, onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
  }
  const isMeBtn = $('[data-act=is-me]', panel);
  if (isMeBtn) isMeBtn.onclick = () => chooseViewer(p.id);
  const notMeBtn = $('[data-act=not-me]', panel);
  if (notMeBtn) notMeBtn.onclick = () => clearViewer();
  const addRel = $('[data-act=relative]', panel);
  if (addRel) addRel.onclick = () => addRelativeModal(detail, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
}
