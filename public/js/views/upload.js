import { api, uploadWithProgress } from '../api.js';
import { canUseAI, aiReady } from '../app.js';
import { html, setHTML, $, $$, personPicker, showError, toast, plural, invalidatePeople, icon } from '../ui.js';
import { dateField } from '../datefield.js';

const BATCH = 8;
const ACCEPT = 'image/*,application/pdf,.pdf,.tif,.tiff,.heic,.txt,audio/*,video/*,.doc,.docx';

export async function render(app, { query }) {
  const { types } = await api.get('/api/documents/types');
  const preset = query.get('person') ? [Number(query.get('person'))] : [];
  setHTML(app, html`
    <div class="page narrow">
      <div class="page-head"><h1>Add papers and photos</h1></div>
      <p class="muted">Snap a photo of a letter, clipping or old picture, or pick ones already on your phone or computer. Scans and PDFs work too.
        For small writing, a close and sharp photo of just that part reads best.</p>
      <div class="dropzone" id="dropzone">
        <div class="upload-choices">
          <label class="big-choice camera">
            <input type="file" id="camera-input" accept="image/*" capture="environment">
            ${icon('camera')}<span>Take a photo</span><span class="small">One page at a time</span>
          </label>
          <label class="big-choice photos">
            <input type="file" id="photos-input" multiple accept="image/*,video/*">
            ${icon('photo')}<span>From your photos</span><span class="small">Pick many at once</span>
          </label>
          <label class="big-choice files">
            <input type="file" id="file-input" multiple accept="${ACCEPT}">
            ${icon('upload')}<span>Choose files</span><span class="small">PDFs, scans and more<span class="drop-text">, or drop them here</span></span>
          </label>
        </div>
      </div>
      <div id="file-list" class="file-list"></div>

      <form class="form card" id="upload-form" style="margin-top:14px">
        <label>Who is in them?<div id="people-picker"></div>
          <span class="hint">Pick everyone who shows up or is written about, as many people as you need. You can add more later.</span></label>
        <label class="check"><input type="checkbox" name="needs_names"><span>Not sure who is in some of them
          <span class="hint">They go in the "Needs sorting" pile, so anyone in the family can add names when they figure it out.</span></span></label>
        <details class="more"><summary>More details</summary>
          <label>Kind<select name="doc_type"><option value="">Work it out for me</option>
            ${Object.entries(types).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
          <div class="grid-2">
            <div class="field"><span class="field-label">Date</span>${dateField('date_text', '', { placeholder: 'When are they from?' })}</div>
            <label>Place<input name="place" placeholder="Town or country"></label>
          </div>
          <label>Notes<textarea name="description" rows="3" placeholder="Where these came from, who gave them to us..."></textarea></label>
          <label class="check"><input type="checkbox" name="is_private"><span>Private
            <span class="hint">Only signed in family can see these.</span></span></label>
        </details>
        ${canUseAI() ? html`
          <label class="check"><input type="checkbox" name="ai_read" checked><span>Have the AI read them
            <span class="hint">It types out the words, adds a title, date and summary, and suggests who is in them. Anything it has read before is filled in from its memory instead, for free.</span></span></label>
          <label class="check indent"><input type="checkbox" name="ai_autolink" checked><span>Let it link people it is sure about</span></label>`
          : aiReady() ? html`<p class="muted small">An editor can have the AI read these later.</p>` : ''}
        <div class="sticky-submit">
          <button class="btn btn-primary btn-big btn-block" id="upload-btn" disabled>Pick some files first</button>
        </div>
        <div id="upload-progress"></div>
      </form>
    </div>`);

  const picker = personPicker($('#people-picker'), { multiple: true, initial: preset, placeholder: 'Type a name...' });
  let files = [];
  const drop = $('#dropzone');

  const drawFiles = () => {
    setHTML($('#file-list'), files.map((f, i) => html`
      <div class="file-item">
        ${f.type.startsWith('image/') && f.size < 25 * 1024 * 1024 ? html`<img data-preview="${i}" alt="">` : html`<span class="file-icon">📄</span>`}
        <span class="file-name">${f.name}</span>
        <button type="button" class="remove" data-remove="${i}" aria-label="Remove ${f.name}">${icon('x')}</button>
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
    const btn = $('#upload-btn');
    btn.disabled = !files.length;
    btn.textContent = files.length ? `Upload ${plural(files.length, 'file')}` : 'Pick some files first';
  };
  const addFiles = (list) => {
    files = files.concat([...list]);
    drawFiles();
  };
  for (const input of [$('#file-input'), $('#camera-input'), $('#photos-input')]) {
    input.onchange = () => {
      addFiles(input.files);
      input.value = '';
    };
  }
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
    btn.textContent = 'Uploading...';
    const total = files.reduce((s, f) => s + f.size, 0);
    let sent = 0;
    const ids = [];
    const dups = [];
    let aiQueued = 0;
    let aiRemembered = 0;
    let aiSkipped = null;
    const progress = $('#upload-progress');
    try {
      for (let i = 0; i < files.length; i += BATCH) {
        const batch = files.slice(i, i + BATCH);
        const fd = new FormData();
        for (const f of batch) fd.append('files', f, f.name);
        for (const [k, v] of new FormData(form)) if (v) fd.append(k, v);
        if (form.elements.ai_autolink && !form.elements.ai_autolink.checked) fd.set('ai_autolink', '0');
        fd.set('people', picker.getIds().join(','));
        const batchSize = batch.reduce((s, f) => s + f.size, 0);
        const result = await uploadWithProgress('/api/documents', fd, (frac) => {
          const pct = Math.round(((sent + frac * batchSize) / total) * 100);
          setHTML(progress, html`<div class="progress"><div style="width:${pct}%"></div></div><p class="muted small">Uploading... ${pct}%</p>`);
        });
        sent += batchSize;
        ids.push(...result.ids);
        dups.push(...(result.duplicates || []));
        aiQueued += result.ai_queued || 0;
        aiRemembered += result.ai_remembered || 0;
        aiSkipped = aiSkipped || result.ai_skipped;
      }
      invalidatePeople();
      files = [];
      drawFiles();
      const firstId = ids[0] || dups[0]?.id;
      const allIds = [...ids, ...dups.map((x) => x.id)];
      const many = allIds.length > 1;
      setHTML(progress, html`<div class="notice notice-success">
        <strong>${ids.length ? `Uploaded ${plural(ids.length, 'file')}.` : 'Nothing new to add.'}</strong>
        ${aiQueued ? html` The AI is reading ${aiQueued === 1 ? 'it' : 'them'} now. Check back in a few minutes to see what it found.` : ''}
        ${aiRemembered ? html`<div class="small" style="margin-top:6px">The AI had already read ${aiRemembered === 1 ? 'one of these' : `${aiRemembered} of these`} before, so it filled ${aiRemembered === 1 ? 'it' : 'them'} in from memory for free.</div>` : ''}
        ${dups.length ? html`<div class="small" style="margin-top:6px">${dups.length === 1 ? 'One file was' : `${dups.length} files were`} already in the archive, so no copy was added:
          ${dups.map((x, i) => html`${i ? ', ' : ''}<a href="#/document/${x.id}">${x.title}</a>`)}${picker.getIds().length ? `. The people you picked were linked to ${dups.length === 1 ? 'it' : 'them'}.` : '.'}</div>` : ''}
        ${aiSkipped ? html`<div class="small" style="margin-top:6px">${aiSkipped}</div>` : ''}
        ${allIds.length ? html`<div class="sort-next">
          <p class="small">${many ? 'Want to go through them now and say who is in each one?' : 'Want to say who is in it now?'}
            If not, anything without names waits under <a href="#/documents?filter=unsorted">Needs sorting</a> for later.</p>
          <button type="button" class="btn btn-primary btn-block" id="sort-now">${icon('stack')} ${many ? `Go through them one at a time (${allIds.length})` : 'Add who is in it'}</button>
        </div>` : ''}
        <div class="form-actions left">
          ${firstId ? html`<a class="btn btn-small" href="#/document/${firstId}">Open ${ids.length + dups.length === 1 ? 'it' : 'the first one'}</a>` : ''}
          <a class="btn btn-small btn-ghost" href="#/documents?sort=newest">See the archive</a>
        </div></div>`);
      const sortNow = $('#sort-now');
      if (sortNow) {
        sortNow.onclick = () => {
          sessionStorage.setItem('sort-batch', JSON.stringify(allIds));
          location.hash = '#/sort?batch=1';
        };
      }
      progress.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('Upload finished.', 'success');
    } catch (err) {
      showError(err);
      setHTML(progress, html`<div class="notice notice-error">${err.message}${ids.length + dups.length ? ` (${plural(ids.length + dups.length, 'file')} did upload.)` : ''}</div>`);
      if (ids.length + dups.length) files = files.slice(ids.length + dups.length);
      drawFiles();
    }
  };
}
