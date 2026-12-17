import { isEditor } from '../app.js';
import { html, setHTML, $, avatar, getPeopleList, plural } from '../ui.js';
import { editPersonModal } from '../forms.js';

export async function render(app) {
  const people = await getPeopleList(true);
  setHTML(app, html`
    <div class="page">
      <div class="page-head">
        <h1>People</h1>
        <div class="page-head-actions">
          <input type="search" id="people-q" placeholder="Search by name..." class="search-input">
          ${isEditor() ? html`<button class="btn btn-primary" id="add-person">Add a person</button>` : ''}
        </div>
      </div>
      <p class="muted">${plural(people.length, 'person', 'people')} in the family tree, grouped by surname.</p>
      <div id="people-list"></div>
    </div>`);

  const draw = () => {
    const q = $('#people-q').value.trim().toLowerCase();
    const list = people.filter((p) => !q || `${p.full_name}`.toLowerCase().includes(q));
    const groups = new Map();
    for (const p of list) {
      const key = (p.last_name || 'No surname').trim();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    setHTML($('#people-list'), keys.length
      ? keys.map((k) => html`
        <section class="surname-group">
          <h2>${k} <span class="count">${groups.get(k).length}</span></h2>
          <div class="people-grid">
            ${groups.get(k).map((p) => html`
              <a class="person-row" href="#/person/${p.id}">
                ${avatar(p, 'md')}
                <span class="person-row-text">
                  <strong>${p.full_name}</strong>
                  <span class="muted small">${[p.life_span, p.birth_place].filter(Boolean).join(' · ')}</span>
                  ${p.doc_count ? html`<span class="muted small">${plural(p.doc_count, 'document')}</span>` : ''}
                </span>
              </a>`)}
          </div>
        </section>`)
      : html`<p class="muted">No one found.</p>`);
  };
  $('#people-q').addEventListener('input', draw);
  draw();
  const add = $('#add-person');
  if (add) add.onclick = () => editPersonModal(null, { onSaved: (id) => { location.hash = `#/person/${id}`; } });
}
