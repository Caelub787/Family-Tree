import { api } from '../api.js';
import { state, isEditor, isFamily, canUseAI, me, needsPlacing } from '../app.js';
import {
  html, esc, setHTML, $, $$, personPicker, avatar, docCard, showError, renderRichText, icon, tint, isPhone, cap,
} from '../ui.js';
import { editPersonModal, addRelativeModal } from '../forms.js';

let chart = null;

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
        ${p.rel ? `<div class="tcard-rel">${esc(p.rel)}</div>` : ''}
      </div>
    </div>`;
}

// Moves the view so the chosen person sits in the middle, at a size that is easy to read.
function centerOnMain(time = 600) {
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
  if (panel && !panel.hidden) {
    // offsetTop and offsetLeft ignore the slide in animation, so this is where the panel ends up.
    if (isPhone()) bottom = Math.max(top + 90, panel.offsetTop);
    else right = panel.offsetLeft;
  }
  const x = right / 2 - main.x * k;
  const y = (top + bottom) / 2 - main.y * k;
  window.d3.select(el).transition().duration(time).call(zoom.transform, window.d3.zoomIdentity.translate(x, y).scale(k));
}

function zoomBy(amount) {
  if (chart) window.f3.handlers.manualZoom({ amount, svg: chart.svg, transition_time: 250 });
}

export async function render(app, { query }) {
  const { people, me: meId } = await api.get('/api/tree');
  const s = state.settings;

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
          ${isFamily()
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

  setHTML(app, html`
    <div class="tree-page">
      <div class="tree-top">
        <div class="tree-search" id="tree-search"></div>
      </div>
      ${needsPlacing() ? html`<a class="tree-banner" href="#/place">${icon('userPlus')}<span>You are not on the tree yet. Add yourself!</span>${icon('right')}</a>` : ''}
      <div id="FamilyChart" class="f3 tree-canvas"></div>
      <div class="tree-controls">
        <button id="zoom-in" aria-label="Zoom in">${icon('plus')}</button>
        <button id="zoom-out" aria-label="Zoom out">${icon('minus')}</button>
        <button id="tree-home" aria-label="Go to the start of the tree" title="Go to the start of the tree">${icon('home')}</button>
        ${meId && ids.has(String(meId)) ? html`<button id="tree-me" class="me-btn" aria-label="Show me" title="Show me">${icon('user')}</button>` : ''}
      </div>
      <aside class="person-panel" id="person-panel" hidden></aside>
    </div>`);

  const phone = isPhone();
  chart = window.f3.createChart('#FamilyChart', people)
    .setTransitionTime(600)
    .setCardXSpacing(phone ? 225 : 250)
    .setCardYSpacing(phone ? 125 : 150)
    .setSingleParentEmptyCard(false)
    .setShowSiblingsOfMain(true);
  chart.setCardHtml()
    .setCardInnerHtmlCreator(cardHtml)
    .setOnCardClick((_e, d) => selectPerson(d.data.id, { recenter: true }))
    .setOnHoverPathToMain();
  chart.updateMainId(mainId);
  chart.updateTree({ initial: true });
  // Small trees fit nicely on screen. Bigger ones would get too tiny to read, so start zoomed in on one person.
  if (phone || people.length > 14) centerOnMain(0);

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

  if (query.get('person')) showPanel(mainId);

  return () => {
    chart = null;
  };
}

function selectPerson(id, { recenter = true, openPanel = true } = {}) {
  sessionStorage.setItem('tree-main', id);
  history.replaceState(null, '', `#/?person=${id}`);
  if (recenter && chart) {
    chart.updateMainId(id);
    chart.updateTree({ tree_position: 'inherit' });
    centerOnMain();
  }
  if (openPanel) showPanel(id);
  else $('#person-panel').hidden = true;
}

async function refreshTree(focusId) {
  const { people } = await api.get('/api/tree');
  if (!chart) return;
  chart.updateData(people);
  if (focusId && people.some((p) => p.id === String(focusId))) chart.updateMainId(String(focusId));
  chart.updateTree({ tree_position: 'inherit' });
  centerOnMain();
}

async function showPanel(id) {
  const panel = $('#person-panel');
  if (!panel) return;
  panel.hidden = false;
  setHTML(panel, html`<div class="sheet-handle"></div><div class="loading"><span class="spinner"></span></div>`);
  let detail;
  try {
    detail = await api.get(`/api/people/${id}`);
  } catch (err) {
    showError(err);
    panel.hidden = true;
    return;
  }
  if (!$('#person-panel')) return;
  const p = detail.person;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : '');
  const rel = (label, list) => (list.length
    ? html`<div class="fam-group"><h3>${label}</h3><div class="mini-rels">${list.map((r) => html`
        <button class="mini-rel" data-person="${r.id}">${avatar(r, 'sm')}
          <span class="row-text"><span class="row-title">${r.display_name}</span>
          <span class="row-sub">${r.relationship === 'you' ? 'You' : [cap(r.relationship), r.life_span].filter(Boolean).join(' · ')}</span></span>
        </button>`)}</div></div>`
    : '');
  const docs = detail.documents;
  const savedLeads = detail.leads.filter((l) => l.status !== 'dismissed');
  const factsHtml = html`${fact('Born', [p.birth_date, p.birth_place].filter(Boolean).join(', '))}
    ${fact('Died', [p.death_date, p.death_place].filter(Boolean).join(', '))}
    ${fact('Buried', p.burial_place)}
    ${fact('Work', p.occupation)}`;
  setHTML(panel, html`
    <div class="sheet-handle"></div>
    <button class="icon-btn panel-close" aria-label="Close">${icon('x')}</button>
    <div class="panel-head">
      ${avatar(p, 'lg')}
      <div>
        <h2>${p.full_name}</h2>
        <div class="muted">${p.life_span}</div>
        ${detail.is_me ? html`<span class="pill pill-green">This is you</span>` : detail.relationship ? html`<span class="pill">Your ${detail.relationship}</span>` : ''}
      </div>
    </div>
    ${p.details_hidden
      ? html`<p class="notice small">This person is living, so their details are only shown to signed in family.</p>`
      : html`${String(factsHtml).trim() ? html`<dl class="facts">${factsHtml}</dl>` : ''}
        ${p.bio ? html`<div class="bio-snippet">${renderRichText(p.bio.length > 300 ? `${p.bio.slice(0, 300)}...` : p.bio)}</div>` : ''}`}
    <div class="panel-actions">
      <a class="btn btn-primary btn-small" href="#/person/${p.id}">Open their page</a>
      ${detail.can_edit ? html`<button class="btn btn-small" data-act="edit">${icon('edit')} Edit</button>` : ''}
      ${isFamily() ? html`<button class="btn btn-small" data-act="relative">${icon('plus')} Add relative</button>` : ''}
      ${canUseAI() && !p.living ? html`<a class="btn btn-small" href="#/person/${p.id}?research=1">${icon('globe')} Find records</a>` : ''}
    </div>
    ${rel('Parents', detail.parents)}
    ${rel(detail.partners.length > 1 ? 'Partners' : 'Partner', detail.partners)}
    ${rel('Children', detail.children)}
    ${rel('Brothers and sisters', detail.siblings)}
    <div class="panel-block">
      <div class="section-head"><h3>Papers and photos <span class="count">${docs.length}</span></h3>
        ${docs.length > 6 ? html`<a class="small" href="#/person/${p.id}">See all</a>` : ''}</div>
      ${docs.length
        ? html`<div class="doc-grid doc-grid-small">${docs.slice(0, 6).map((d) => docCard(d, { showPeople: false }))}</div>`
        : html`<p class="muted small">Nothing linked yet.${isFamily() ? html` <a href="#/upload?person=${p.id}">Add some</a>` : ''}</p>`}
      ${savedLeads.length ? html`<p class="muted small">${savedLeads.length} possible ${savedLeads.length === 1 ? 'record' : 'records'} found online. <a href="#/person/${p.id}#leads">See them</a></p>` : ''}
    </div>
  `);
  panel.scrollTop = 0;
  centerOnMain(400);
  $('.panel-close', panel).onclick = () => {
    panel.hidden = true;
    centerOnMain(400);
  };
  $$('[data-person]', panel).forEach((b) => {
    b.onclick = () => selectPerson(b.dataset.person, { recenter: true });
  });
  const edit = $('[data-act=edit]', panel);
  if (edit) edit.onclick = () => editPersonModal(p, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
  const addRel = $('[data-act=relative]', panel);
  if (addRel) addRel.onclick = () => addRelativeModal(detail, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
}
