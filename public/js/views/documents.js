import { api } from '../api.js';
import { isEditor, aiReady } from '../app.js';
import { html, setHTML, $, docCard, getPeopleList, showError, toast, plural } from '../ui.js';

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
        <h1>Documents and photos</h1>
        <div class="page-head-actions">
          ${isEditor() ? html`<a class="btn btn-primary" href="#/upload">Upload</a>` : ''}
        </div>
      </div>
      ${status?.unread_documents ? html`<div class="notice notice-ai">
        ${plural(status.unread_documents, 'document has', 'documents have')} not been read by the AI yet.
        The AI can write out the text, summarize it, and link it to the right people.
        <button class="btn btn-small" id="read-all">Read them all</button></div>` : ''}
      <form class="filters" id="filters">
        <input type="search" name="q" placeholder="Search words inside documents..." value="${f.q}" class="search-input">
        <select name="type">
          <option value="">All kinds</option>
          ${Object.entries(types).map(([k, label]) => html`<option value="${k}" ${f.type === k ? 'selected' : ''}>${label}</option>`)}
        </select>
        <select name="person">
          <option value="">Anyone</option>
          <option value="none" ${f.person === 'none' ? 'selected' : ''}>Not linked to anyone yet</option>
          ${people.map((p) => html`<option value="${p.id}" ${f.person === String(p.id) ? 'selected' : ''}>${p.full_name}</option>`)}
        </select>
        <select name="sort">
          <option value="date" ${f.sort === 'date' ? 'selected' : ''}>Oldest first</option>
          <option value="newest" ${f.sort === 'newest' ? 'selected' : ''}>Recently added</option>
          <option value="title" ${f.sort === 'title' ? 'selected' : ''}>By title</option>
          ${f.q ? html`<option value="relevance" ${f.sort === 'relevance' ? 'selected' : ''}>Best match</option>` : ''}
        </select>
      </form>
      <p class="muted small" id="doc-count"></p>
      <div class="doc-grid" id="doc-grid"></div>
      <div class="center"><button class="btn" id="more" hidden>Show more</button></div>
    </div>`);

  const form = $('#filters');
  let timer = null;
  const apply = () => {
    const params = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v && !(k === 'sort' && v === 'date')) params.set(k, v);
    const qs = params.toString();
    history.replaceState(null, '', `#/documents${qs ? `?${qs}` : ''}`);
    Object.assign(f, { q: '', type: '', person: '', sort: 'date' }, Object.fromEntries(params));
    load(true);
  };
  form.addEventListener('change', apply);
  form.addEventListener('input', (e) => {
    if (e.target.name !== 'q') return;
    clearTimeout(timer);
    timer = setTimeout(apply, 350);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    apply();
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
    setHTML($('#doc-grid'), loaded.length ? loaded.map((d) => docCard(d)) : html`<p class="muted">No documents found.</p>`);
    $('#doc-count').textContent = data.total ? `Showing ${loaded.length} of ${plural(data.total, 'item')}` : '';
    $('#more').hidden = loaded.length >= data.total;
  }
  $('#more').onclick = () => load(false).catch(showError);
  await load(true);

  const readAll = $('#read-all');
  if (readAll) {
    readAll.onclick = async () => {
      try {
        const { queued } = await api.post('/api/ai/read-all');
        toast(`The AI is reading ${plural(queued, 'document')}. This runs in the background; check back in a few minutes.`, 'success', 7000);
        readAll.closest('.notice').remove();
        load(true);
      } catch (err) {
        showError(err);
      }
    };
  }
}
