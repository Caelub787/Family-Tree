import { api } from '../api.js';
import { isEditor, isFamily, aiReady } from '../app.js';
import { html, setHTML, $, $$, docCard, getPeopleList, showError, toast, plural, icon } from '../ui.js';

const PAGE = 60;

export async function render(app, { query }) {
  const [{ types }, people] = await Promise.all([api.get('/api/documents/types'), getPeopleList()]);
  const f = {
    q: query.get('q') || '',
    type: query.get('type') || '',
    person: query.get('person') || '',
    sort: query.get('sort') || 'date',
  };
  let status = null;
  if (isEditor() && aiReady()) status = await api.get('/api/ai/status').catch(() => null);

  setHTML(app, html`
    <div class="page">
      <div class="page-head">
        <h1>Archive</h1>
        ${isFamily() ? html`<a class="btn btn-clay btn-small" href="#/upload">${icon('camera')} Add papers</a>` : ''}
      </div>
      ${status?.unread_documents ? html`<div class="notice notice-ai">
        ${plural(status.unread_documents, 'item has', 'items have')} not been read by the AI yet.
        It can type out the words, sum it up, and link it to the right people.
        <div><button class="btn btn-small" id="read-all">${icon('sparkle')} Read them all</button></div></div>` : ''}
      <form class="archive-tools" id="filters">
        <div class="search-bar">${icon('search')}<input type="search" name="q" placeholder="Search words inside papers..." value="${f.q}" enterkeyhint="search"></div>
        <div class="row2">
          <select name="person" aria-label="Person">
            <option value="">Anyone</option>
            <option value="none" ${f.person === 'none' ? 'selected' : ''}>Not linked to anyone</option>
            ${people.map((p) => html`<option value="${p.id}" ${f.person === String(p.id) ? 'selected' : ''}>${p.full_name}</option>`)}
          </select>
          <select name="sort" aria-label="Order">
            <option value="date" ${f.sort === 'date' ? 'selected' : ''}>Oldest first</option>
            <option value="newest" ${f.sort === 'newest' ? 'selected' : ''}>Newest added</option>
            <option value="title" ${f.sort === 'title' ? 'selected' : ''}>By title</option>
            ${f.q ? html`<option value="relevance" ${f.sort === 'relevance' ? 'selected' : ''}>Best match</option>` : ''}
          </select>
        </div>
        <input type="hidden" name="type" value="${f.type}">
      </form>
      <div class="filter-chips" id="type-chips">
        <button type="button" class="filter-chip ${!f.type ? 'on' : ''}" data-type="">All</button>
        ${Object.entries(types).map(([k, label]) => html`<button type="button" class="filter-chip ${f.type === k ? 'on' : ''}" data-type="${k}">${label}</button>`)}
      </div>
      <p class="muted small" id="doc-count"></p>
      <div class="doc-grid" id="doc-grid"></div>
      <div class="center" style="margin-top:16px"><button class="btn" id="more" hidden>Show more</button></div>
    </div>`);

  const form = $('#filters');
  let timer = null;
  const apply = () => {
    const params = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v && !(k === 'sort' && v === 'date')) params.set(k, v);
    const qs = params.toString();
    history.replaceState(null, '', `#/documents${qs ? `?${qs}` : ''}`);
    Object.assign(f, { q: '', type: '', person: '', sort: 'date' }, Object.fromEntries(params));
    load(true).catch(showError);
  };
  form.addEventListener('change', apply);
  form.addEventListener('input', (e) => {
    if (e.target.name !== 'q') return;
    clearTimeout(timer);
    timer = setTimeout(apply, 350);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    e.target.elements.q.blur();
    apply();
  });
  $$('[data-type]').forEach((b) => {
    b.onclick = () => {
      form.elements.type.value = b.dataset.type;
      $$('[data-type]').forEach((x) => x.classList.toggle('on', x === b));
      apply();
    };
  });

  let offset = 0;
  let loaded = [];
  async function load(reset) {
    if (reset) {
      offset = 0;
      loaded = [];
    }
    const params = new URLSearchParams({ ...f, limit: PAGE, offset });
    const data = await api.get(`/api/documents?${params}`);
    loaded = loaded.concat(data.items);
    offset += data.items.length;
    if (!$('#doc-grid')) return;
    setHTML($('#doc-grid'), loaded.length ? loaded.map((d) => docCard(d)) : '');
    if (!loaded.length) {
      const filtered = f.q || f.type || f.person;
      setHTML($('#doc-count'), filtered ? 'Nothing matches that.' : html`Nothing here yet.${isFamily() ? html` <a href="#/upload">Add the first papers or photos</a>.` : ''}`);
    } else {
      $('#doc-count').textContent = data.total > loaded.length ? `Showing ${loaded.length} of ${data.total}` : plural(data.total, 'item');
    }
    $('#more').hidden = loaded.length >= data.total;
  }
  $('#more').onclick = () => load(false).catch(showError);
  await load(true);

  const readAll = $('#read-all');
  if (readAll) {
    readAll.onclick = async () => {
      try {
        const { queued } = await api.post('/api/ai/read-all');
        toast(`The AI is reading ${plural(queued, 'item')} in the background. Check back in a few minutes.`, 'success', 7000);
        readAll.closest('.notice').remove();
        load(true);
      } catch (err) {
        showError(err);
      }
    };
  }
}
