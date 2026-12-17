import { api, uploadWithProgress } from '../api.js';
import { aiReady } from '../app.js';
import { html, setHTML, $, $$, personPicker, fileSize, showError, toast, plural, invalidatePeople } from '../ui.js';

const BATCH = 8;

export async function render(app, { query }) {
  const { types } = await api.get('/api/documents/types');
  const preset = query.get('person') ? [Number(query.get('person'))] : [];
  setHTML(app, html`
    <div class="page narrow">
      <h1>Upload documents and photos</h1>
      <p class="muted">Scans, phone photos of letters and clippings, PDFs, and even audio recordings all work.
        Tip: for newspaper clippings and small writing, a close, sharp photo of just the part you want reads best.</p>
      <label class="dropzone" id="dropzone">
        <input type="file" id="file-input" multiple accept="image/*,application/pdf,.pdf,.tif,.tiff,.heic,.txt,audio/*,video/*,.doc,.docx">
        <span class="dropzone-big">Drop files here</span>
        <span class="muted">or click to choose them (you can pick many at once)</span>
      </label>
      <div id="file-list" class="file-list"></div>

      <form class="form card-box" id="upload-form">
        <h2>Details for these files</h2>
        <p class="muted small">Everything here is optional and applies to all the files above. You can change each one later.</p>
        <label>Who is in them or who are they about?<div id="people-picker"></div></label>
        <div class="grid-3">
          <label>Kind<select name="doc_type"><option value="">Work it out</option>
            ${Object.entries(types).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
          <label>Date<input name="date_text" placeholder="About 1950"></label>
          <label>Place<input name="place" placeholder="Town or country"></label>
        </div>
        <label>Notes<textarea name="description" rows="3" placeholder="Where these came from, who gave them to us..."></textarea></label>
        <label class="check"><input type="checkbox" name="is_private"> Private: only signed in family editors can see these</label>
        ${aiReady() ? html`
          <label class="check"><input type="checkbox" name="ai_read" checked> Have the AI read them
            <span class="muted small">(writes out the text, adds a summary, title and date, and suggests who is in them)</span></label>
          <label class="check indent"><input type="checkbox" name="ai_autolink" checked> Let the AI link people it is sure about</label>`
          : html`<p class="muted small">The AI reader is not set up yet, so files will be stored without transcriptions. You can have the AI read them later.</p>`}
        <div class="form-actions">
          <button class="btn btn-primary btn-big" id="upload-btn" disabled>Upload</button>
        </div>
        <div id="upload-progress"></div>
      </form>
    </div>`);

  const picker = personPicker($('#people-picker'), { multiple: true, initial: preset, placeholder: 'Type a name...' });
  let files = [];
  const input = $('#file-input');
  const drop = $('#dropzone');

  const drawFiles = () => {
    setHTML($('#file-list'), files.map((f, i) => html`
      <div class="file-item">
        ${f.type.startsWith('image/') && f.size < 25 * 1024 * 1024 ? html`<img data-preview="${i}" alt="">` : html`<span class="file-icon">📄</span>`}
        <span class="file-name">${f.name}<span class="muted small">${fileSize(f.size)}</span></span>
        <button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove">✕</button>
      </div>`));
    $$('[data-preview]').forEach((img) => {
      const url = URL.createObjectURL(files[Number(img.dataset.preview)]);
      img.src = url;
      img.onload = () => URL.revokeObjectURL(url);
    });
    $$('[data-remove]').forEach((b) => {
      b.onclick = () => {
        files.splice(Number(b.dataset.remove), 1);
        drawFiles();
      };
    });
    $('#upload-btn').disabled = !files.length;
    $('#upload-btn').textContent = files.length ? `Upload ${plural(files.length, 'file')}` : 'Upload';
  };
  const addFiles = (list) => {
    files = files.concat([...list]);
    drawFiles();
  };
  input.onchange = () => {
    addFiles(input.files);
    input.value = '';
  };
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove('over');
  }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

  $('#upload-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!files.length) return;
    const form = e.target;
    const btn = $('#upload-btn');
    btn.disabled = true;
    const total = files.reduce((s, f) => s + f.size, 0);
    let sent = 0;
    const ids = [];
    let aiQueued = 0;
    const progress = $('#upload-progress');
    try {
      for (let i = 0; i < files.length; i += BATCH) {
        const batch = files.slice(i, i + BATCH);
        const fd = new FormData();
        for (const f of batch) fd.append('files', f, f.name);
        for (const [k, v] of new FormData(form)) if (v) fd.append(k, v);
        if (!form.elements.ai_autolink?.checked) fd.set('ai_autolink', '0');
        fd.set('people', picker.getIds().join(','));
        const batchSize = batch.reduce((s, f) => s + f.size, 0);
        const result = await uploadWithProgress('/api/documents', fd, (frac) => {
          const pct = Math.round(((sent + frac * batchSize) / total) * 100);
          setHTML(progress, html`<div class="progress"><div style="width:${pct}%"></div></div><p class="muted small">Uploading... ${pct}%</p>`);
        });
        sent += batchSize;
        ids.push(...result.ids);
        aiQueued += result.ai_queued || 0;
      }
      invalidatePeople();
      files = [];
      drawFiles();
      setHTML(progress, html`<div class="notice notice-success">
        Uploaded ${plural(ids.length, 'file')}.
        ${aiQueued ? html` The AI is reading ${aiQueued === 1 ? 'it' : 'them'} in the background; refresh the documents page in a few minutes to see the results.` : ''}
        <div class="form-actions left">
          <a class="btn btn-small" href="#/documents?sort=newest">See them</a>
          <a class="btn btn-small" href="#/document/${ids[0]}">Open the first one</a>
        </div></div>`);
      toast('Upload finished.', 'success');
    } catch (err) {
      showError(err);
      setHTML(progress, html`<div class="notice notice-error">${err.message}${ids.length ? ` (${plural(ids.length, 'file')} did upload.)` : ''}</div>`);
      if (ids.length) files = files.slice(ids.length);
      drawFiles();
    }
  };
}
