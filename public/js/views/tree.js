import { api } from '../api.js';
import { state, isEditor, canChat } from '../app.js';
import {
  html, esc, setHTML, $, $$, personPicker, avatar, docCard, showError, renderRichText,
} from '../ui.js';
import { editPersonModal, addRelativeModal } from '../forms.js';

let chart = null;

function cardHtml(d) {
  const p = d.data.data;
  const initials = (p.name || '?').split(' ').map((w) => w[0]).filter(Boolean).slice(0, 2).join('');
  return `
    <div class="card-inner tcard tcard-${esc(p.sex)}">
      <div class="tcard-photo">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : `<span>${esc(initials)}</span>`}</div>
      <div class="tcard-text">
        <div class="tcard-name">${esc(p.name)}</div>
        <div class="tcard-dates">${esc(p.life_span || '')}</div>
        ${p.docs ? `<div class="tcard-docs">${p.docs} ${p.docs === 1 ? 'document' : 'documents'}</div>` : ''}
      </div>
    </div>`;
}

export async function render(app, { query }) {
  const { people } = await api.get('/api/tree');
  const s = state.settings;

  if (!people.length) {
    setHTML(app, html`
      <div class="page narrow welcome">
        <h1>${s.site_title}</h1>
        ${s.site_intro ? renderRichText(s.site_intro) : ''}
        <div class="card-box">
          <h2>The family tree is empty</h2>
          ${isEditor()
            ? html`<p>Start with one person, such as Nana. You can then add parents, children and partners from their card.
                If someone in the family already has a tree on Ancestry or FamilySearch, you can also bring it in from
                <a href="#/settings">Settings</a> as a GEDCOM file.</p>
                <button class="btn btn-primary" id="add-first">Add the first person</button>`
            : html`<p>Nothing has been added yet. If you are a family member, <a href="#/login">sign in</a> to start building the tree.</p>`}
        </div>
      </div>`);
    const btn = $('#add-first');
    if (btn) btn.onclick = () => editPersonModal(null, { onSaved: (id) => { location.hash = `#/?person=${id}`; } });
    return;
  }

  const ids = new Set(people.map((p) => p.id));
  const wanted = query.get('person') || sessionStorage.getItem('tree-main') || String(s.root_person_id || '');
  const mainId = ids.has(wanted) ? wanted : people[0].id;

  setHTML(app, html`
    <div class="tree-page">
      <div class="tree-toolbar">
        <div class="tree-search" id="tree-search"></div>
        <button class="btn btn-small" id="tree-home" title="Go back to the main person of the tree">Home</button>
        <span class="muted small tree-help">Click a person to see their story and documents. Drag to move around, scroll or pinch to zoom.</span>
      </div>
      <div id="FamilyChart" class="f3 tree-canvas"></div>
      <aside class="person-panel" id="person-panel" hidden></aside>
    </div>`);

  chart = window.f3.createChart('#FamilyChart', people)
    .setTransitionTime(600)
    .setCardXSpacing(250)
    .setCardYSpacing(150)
    .setSingleParentEmptyCard(false)
    .setShowSiblingsOfMain(true);
  chart.setCardHtml()
    .setCardInnerHtmlCreator(cardHtml)
    .setOnCardClick((_e, d) => selectPerson(d.data.id, { recenter: true }))
    .setOnHoverPathToMain();
  chart.updateMainId(mainId);
  chart.updateTree({ initial: true });

  personPicker($('#tree-search'), {
    placeholder: 'Find someone in the tree...',
    onPick: (id) => selectPerson(String(id), { recenter: true }),
  });
  $('#tree-home').onclick = () => {
    const home = String(s.root_person_id || people[0].id);
    selectPerson(ids.has(home) ? home : people[0].id, { recenter: true, openPanel: false });
  };

  if (query.get('person')) selectPerson(mainId, { recenter: false });

  return () => {
    chart = null;
  };
}

function selectPerson(id, { recenter = true, openPanel = true } = {}) {
  sessionStorage.setItem('tree-main', id);
  history.replaceState(null, '', `#/?person=${id}`);
  if (recenter && chart) {
    chart.updateMainId(id);
    chart.updateTree({});
  }
  if (openPanel) showPanel(id);
  else $('#person-panel').hidden = true;
}

async function refreshTree(focusId) {
  const { people } = await api.get('/api/tree');
  if (!chart) return;
  chart.updateData(people);
  if (focusId && people.some((p) => p.id === String(focusId))) chart.updateMainId(String(focusId));
  chart.updateTree({});
}

async function showPanel(id) {
  const panel = $('#person-panel');
  if (!panel) return;
  panel.hidden = false;
  setHTML(panel, html`<div class="panel-loading">Loading...</div>`);
  let detail;
  try {
    detail = await api.get(`/api/people/${id}`);
  } catch (err) {
    showError(err);
    panel.hidden = true;
    return;
  }
  const p = detail.person;
  const fact = (label, value) => (value ? html`<div class="fact"><span>${label}</span><strong>${value}</strong></div>` : '');
  const rel = (label, list) => (list.length
    ? html`<div class="rel-group"><h4>${label}</h4>${list.map((r) => html`<button class="rel-link" data-person="${r.id}">${avatar(r, 'xs')} ${r.display_name}<span class="muted small">${r.life_span}</span></button>`)}</div>`
    : '');
  const docs = detail.documents;
  const savedLeads = detail.leads.filter((l) => l.status !== 'dismissed');
  setHTML(panel, html`
    <button class="icon-btn panel-close" aria-label="Close">✕</button>
    <div class="panel-head">
      ${avatar(p, 'lg')}
      <div>
        <h2>${p.full_name}</h2>
        <div class="muted">${p.life_span}</div>
      </div>
    </div>
    ${p.details_hidden
      ? html`<p class="notice">This person is living, so their details are only shown to signed in family members.</p>`
      : html`<div class="facts">
          ${fact('Born', [p.birth_date, p.birth_place].filter(Boolean).join(', '))}
          ${fact('Died', [p.death_date, p.death_place].filter(Boolean).join(', '))}
          ${fact('Buried', p.burial_place)}
          ${fact('Work', p.occupation)}
        </div>
        ${p.bio ? html`<div class="bio-snippet">${renderRichText(p.bio.length > 400 ? `${p.bio.slice(0, 400)}...` : p.bio)}</div>` : ''}`}
    <div class="panel-actions">
      <a class="btn btn-primary btn-small" href="#/person/${p.id}">Open full page</a>
      ${isEditor() ? html`
        <button class="btn btn-small" data-act="edit">Edit</button>
        <button class="btn btn-small" data-act="relative">Add relative</button>` : ''}
      ${isEditor() && canChat() && !p.living ? html`<a class="btn btn-small" href="#/person/${p.id}?research=1">Find records online</a>` : ''}
    </div>
    <div class="rels">
      ${rel('Parents', detail.parents)}
      ${rel(detail.partners.length > 1 ? 'Partners' : 'Partner', detail.partners)}
      ${rel('Children', detail.children)}
      ${rel('Brothers and sisters', detail.siblings)}
    </div>
    <h3>Documents and photos <span class="count">${docs.length}</span></h3>
    ${docs.length
      ? html`<div class="doc-grid doc-grid-small">${docs.slice(0, 8).map((d) => docCard(d, { showPeople: false }))}</div>
          ${docs.length > 8 ? html`<a href="#/person/${p.id}">See all ${docs.length}</a>` : ''}`
      : html`<p class="muted">No documents linked yet.${isEditor() ? html` <a href="#/upload?person=${p.id}">Upload some</a>` : ''}</p>`}
    ${savedLeads.length ? html`<p class="muted small">${savedLeads.length} possible ${savedLeads.length === 1 ? 'record' : 'records'} found online. <a href="#/person/${p.id}#leads">See them</a></p>` : ''}
  `);
  $('.panel-close', panel).onclick = () => (panel.hidden = true);
  $$('[data-person]', panel).forEach((b) => {
    b.onclick = () => selectPerson(b.dataset.person, { recenter: true });
  });
  const edit = $('[data-act=edit]', panel);
  if (edit) edit.onclick = () => editPersonModal(p, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
  const addRel = $('[data-act=relative]', panel);
  if (addRel) addRel.onclick = () => addRelativeModal(detail, { onSaved: () => { refreshTree(p.id); showPanel(p.id); } });
}
