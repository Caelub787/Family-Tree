import { isFamily, me, needsPlacing } from '../app.js';
import { html, setHTML, $, $$, getPeopleList, plural, personRow, icon } from '../ui.js';
import { editPersonModal } from '../forms.js';

export async function render(app) {
  const people = await getPeopleList(true);
  const placed = !!me()?.person_id;
  const filters = [['all', 'Everyone']];
  if (placed) filters.push(['mine', 'Related to me']);
  filters.push(['docs', 'Has papers'], ['nodates', 'Missing dates']);
  if (isFamily()) filters.push(['joined', 'On the site']);
  let filter = sessionStorage.getItem('people-filter') || 'all';
  if (!filters.some(([k]) => k === filter)) filter = 'all';

  setHTML(app, html`
    <div class="page narrow">
      <div class="page-head">
        <h1>People <span class="count">${people.length}</span></h1>
        ${isFamily() ? html`<button class="btn btn-small" id="add-person">${icon('plus')} Add</button>` : ''}
      </div>
      ${needsPlacing() ? html`<a class="notice notice-who place-nudge" href="#/place">${icon('userPlus')}
        <div><strong>Put yourself on the tree</strong><br>Then everyone here shows how they're related to you, like "your mother" or "your second cousin".</div></a>` : ''}
      <div class="search-bar">${icon('search')}<input type="search" id="people-q" placeholder="Search by name..." enterkeyhint="search"></div>
      <div class="filter-chips" id="people-filters" style="margin-top:10px">
        ${filters.map(([k, label]) => html`<button class="filter-chip ${k === filter ? 'on' : ''}" data-filter="${k}">${label}</button>`)}
      </div>
      <div id="people-list"></div>
    </div>`);

  const draw = () => {
    const q = $('#people-q').value.trim().toLowerCase();
    let list = people.filter((p) => !q || `${p.full_name} ${p.maiden_name || ''} ${p.display_name}`.toLowerCase().includes(q));
    if (filter === 'mine') list = list.filter((p) => p.relationship);
    if (filter === 'docs') list = list.filter((p) => p.doc_count);
    if (filter === 'nodates') list = list.filter((p) => !p.living && !/\d/.test(p.life_span || ''));
    if (filter === 'joined') list = list.filter((p) => p.has_account);
    const groups = new Map();
    for (const p of list) {
      const key = (p.last_name || 'No surname').trim();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    const sub = (p) => [p.life_span, p.doc_count ? plural(p.doc_count, 'paper') : ''].filter(Boolean).join(' · ');
    setHTML($('#people-list'), keys.length
      ? keys.map((k) => html`
        <div class="list" style="margin-top:14px">
          <div class="list-head">${k}<span class="count">${groups.get(k).length}</span></div>
          ${groups.get(k).map((p) => personRow(p, { sub: sub(p) }))}
        </div>`)
      : html`<div class="empty">No one found.</div>`);
  };
  $('#people-q').addEventListener('input', draw);
  $$('[data-filter]').forEach((b) => {
    b.onclick = () => {
      filter = b.dataset.filter;
      sessionStorage.setItem('people-filter', filter);
      $$('[data-filter]').forEach((x) => x.classList.toggle('on', x === b));
      draw();
    };
  });
  draw();
  const add = $('#add-person');
  if (add) add.onclick = () => editPersonModal(null, { onSaved: (id) => { location.hash = `#/person/${id}`; } });
}
