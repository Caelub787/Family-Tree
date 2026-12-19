import { api } from '../api.js';
import { isEditor, isFamily, aiReady, canChange } from '../app.js';
import { html, setHTML, $, $$, docCard, getPeopleList, showError, toast, plural, icon, readAllMessage } from '../ui.js';

const PAGE = 60;

export async function render(app, { query }) {
  const [{ types }, people] = await Promise.all([api.get('/api/documents/types'), getPeopleList()]);
  const f = {
    q: query.get('q') || '',
    type: query.get('type') || '',
    person: query.get('person') || '',
    sort: query.get('sort') || 'date',
    filter: canChange() && query.get('filter') === 'unsorted' ? 'unsorted' : '',
  };
  let status = null;
  if (isEditor() && aiReady()) status = await api.get('/api/ai/status').catch(() => null);
  // How many photos and papers still need names (nobody linked, or marked as not sure).
  const unsorted = canChange() ? (await api.get('/api/documents?unsorted=1&limit=1').catch(() => null))?.total || 0 : 0;

  setHTML(app, html`
    <div class="page">
      <div class="page-head">
        <h1>Archive</h1>
        ${canChange() ? html`<a class="btn btn-clay btn-small" href="#/upload">${icon('camera')} Add papers</a>` : ''}
        <p class="page-sub">Letters, photos, clippings and everything else the family has kept.</p>
      </div>
      ${unsorted && !f.filter ? html`<div class="notice notice-who">
        <span class="who-mark">?</span>
        <div>${plural(unsorted, 'photo or paper still needs', 'photos and papers still need')} names. Know who is in them?
          <div class="action-row" style="margin-top:8px">
            <a class="btn btn-small btn-primary" href="#/sort">${icon('stack')} Go through them one at a time</a>
            <button type="button" class="btn btn-small btn-ghost" data-show-unsorted>Show them</button>
          </div></div></div>` : ''}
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
        <input type="hidden" name="filter" value="${f.filter}">
      </form>
      ${f.filter ? html`<div class="notice notice-who small">Showing photos and papers that still need names.
        <a class="btn btn-small btn-primary" href="#/sort" style="margin-left:6px">${icon('stack')} Go through them</a></div>` : ''}
      <div class="filter-chips" id="type-chips">
        ${canChange() ? html`<button type="button" class="filter-chip chip-who ${f.filter ? 'on' : ''}" data-filter="unsorted">? Needs sorting${unsorted ? ` (${unsorted})` : ''}</button>` : ''}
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
    Object.assign(f, { q: '', type: '', person: '', sort: 'date', filter: '' }, Object.fromEntries(params));
    load(true).catch(showError);
  };
  const toggleUnsorted = (on) => {
    form.elements.filter.value = on ? 'unsorted' : '';
    // Redraw the page so the notices match.
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    if (on) params.set('filter', 'unsorted');
    else params.delete('filter');
    const qs = params.toString();
    location.hash = `#/documents${qs ? `?${qs}` : ''}`;
  };
  $('[data-filter]')?.addEventListener('click', () => toggleUnsorted(!f.filter));
  $('[data-show-unsorted]')?.addEventListener('click', () => toggleUnsorted(true));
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
  let latest = 0;
  async function load(reset) {
    // Only the newest request gets to draw. On a slow connection, quick taps on
    // filters or fast typing would otherwise mix two sets of results together.
    const mine = ++latest;
    const { filter, ...rest } = f;
    const params = new URLSearchParams({ ...rest, limit: PAGE, offset: reset ? 0 : offset });
    if (filter === 'unsorted') params.set('unsorted', '1');
    const data = await api.get(`/api/documents?${params}`);
    if (mine !== latest || !grid.isConnected) return;
    if (reset) {
      offset = 0;
      loaded = [];
    }
    loaded = loaded.concat(data.items);
    offset += data.items.length;
    setHTML(grid, loaded.length ? loaded.map((d) => docCard(d)) : '');
    if (!loaded.length) {
      const filtered = f.q || f.type || f.person || f.filter;
      setHTML($('#doc-count'), f.filter && !f.q && !f.type && !f.person ? 'Everything has names. Nice work!'
        : filtered ? 'Nothing matches that. Try fewer words or another filter.' : html`The archive is empty for now.${canChange() ? html` Got an old photo or letter? <a href="#/upload">Add the first one</a>.` : ''}`);
    } else {
      $('#doc-count').textContent = data.total > loaded.length ? `Showing ${loaded.length} of ${data.total}` : plural(data.total, 'item');
    }
    $('#more').hidden = loaded.length >= data.total;
  }
  const grid = $('#doc-grid');
  $('#more').onclick = () => load(false).catch(showError);
  await load(true);

  const readAll = $('#read-all');
  if (readAll) {
    readAll.onclick = async () => {
      try {
        const r = await api.post('/api/ai/read-all');
        toast(readAllMessage(r), 'success', 7000);
        readAll.closest('.notice').remove();
        load(true);
      } catch (err) {
        showError(err);
      }
    };
  }
}
