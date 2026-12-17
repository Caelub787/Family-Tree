import { api } from '../api.js';
import { isEditor, aiReady } from '../app.js';
import {
  html, setHTML, $, $$, openModal, formData, showError, toast, confirmDialog, personPicker, fileSize, docIcon,
  renderRichText, invalidatePeople, busy,
} from '../ui.js';

let stop = null;

function viewer(d) {
  if (d.is_image && d.view_url) {
    return html`<div class="viewer viewer-image" title="Click to zoom in and out"><img src="${d.view_url}" alt="${d.title}"></div>`;
  }
  if (d.is_pdf) return html`<iframe class="viewer viewer-pdf" src="${d.file_url}" title="${d.title}"></iframe>`;
  if (d.mime_type.startsWith('audio/')) return html`<div class="viewer viewer-other"><audio controls src="${d.file_url}"></audio></div>`;
  if (d.mime_type.startsWith('video/')) return html`<div class="viewer"><video controls src="${d.file_url}" class="viewer-video"></video></div>`;
  if (d.mime_type === 'text/plain') return html`<iframe class="viewer viewer-pdf" src="${d.file_url}" title="${d.title}"></iframe>`;
  return html`<div class="viewer viewer-other"><span class="doc-icon big">${docIcon(d.doc_type)}</span>
    <p>This kind of file cannot be shown here.</p><a class="btn" href="${d.file_url}?download=1">Download it</a></div>`;
}

export async function render(app, { params }) {
  stop?.();
  const id = Number(params[0]);
  const { document: d, prev_id: prevId, next_id: nextId } = await api.get(`/api/documents/${id}`);
  const editor = isEditor();
  const linkedIds = d.people.map((p) => p.id);
  const suggestions = (d.ai_people || []).filter((s) => s.person_id && !linkedIds.includes(s.person_id));
  const others = (d.ai_people || []).filter((s) => !s.person_id);
  const aiBusy = d.ai_status === 'queued' || d.ai_status === 'running';

  setHTML(app, html`
    <div class="page doc-page">
      <div class="doc-nav">
        <a href="#/documents">All documents</a>
        <span>
          ${prevId ? html`<a class="btn btn-small btn-ghost" href="#/document/${prevId}">Previous</a>` : ''}
          ${nextId ? html`<a class="btn btn-small btn-ghost" href="#/document/${nextId}">Next</a>` : ''}
        </span>
      </div>
      <div class="doc-layout">
        <div class="doc-view">${viewer(d)}
          <div class="muted small doc-file">
            ${d.original_name} · ${fileSize(d.size)}${d.width ? ` · ${d.width} by ${d.height} pixels` : ''}
            · <a href="${d.file_url}?download=1">Download original</a>
            ${d.view_url ? html` · <a href="${d.view_url}" target="_blank" rel="noopener">Open full size</a>` : ''}
          </div>
        </div>
        <div class="doc-info">
          <div class="doc-kind">${docIcon(d.doc_type)} ${d.doc_type_label}${d.is_private ? html` <span class="badge badge-private">Private</span>` : ''}</div>
          <h1>${d.title}</h1>
          <div class="muted">${[d.date_text, d.place].filter(Boolean).join(' · ')}</div>

          <h3>People</h3>
          <div class="chip-row">
            ${d.people.length ? d.people.map((p) => html`<span class="chip"><a href="#/person/${p.id}">${p.name}</a>
              ${editor ? html`<button data-unlink="${p.id}" aria-label="Remove ${p.name}">✕</button>` : ''}</span>`)
              : html`<span class="muted small">No one linked yet.</span>`}
          </div>
          ${editor ? html`<div class="add-people"><div id="people-picker"></div><button class="btn btn-small" id="add-people">Link</button></div>` : ''}

          ${d.description ? html`<h3>Notes</h3><div class="prose">${renderRichText(d.description)}</div>` : ''}

          ${editor || d.ai_summary || d.ai_facts?.length ? html`<div class="ai-box">
            <div class="ai-box-head">
              <h3>What the AI found</h3>
              ${editor && aiReady() ? html`<button class="btn btn-small" id="ai-read" ${aiBusy ? 'disabled' : ''}>${d.ai_status === 'done' ? 'Read again' : 'Read with AI'}</button>` : ''}
            </div>
            <div id="ai-status">
              ${aiBusy ? html`<p><span class="spinner"></span> The AI is reading this now...</p>` : ''}
              ${d.ai_status === 'error' ? html`<div class="notice notice-error small">${d.ai_error}</div>` : ''}
              ${d.ai_status === 'none' ? html`<p class="muted small">${aiReady() ? 'Not read yet.' : 'The AI is not set up on this site.'}</p>` : ''}
            </div>
            ${d.ai_summary ? html`<div class="prose">${renderRichText(d.ai_summary)}</div>` : ''}
            ${d.ai_facts?.length ? html`<h4>Facts</h4><ul class="facts-list">${d.ai_facts.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
            ${editor && suggestions.length ? html`<h4>People the AI thinks are in it</h4>
              <ul class="suggest-list">${suggestions.map((s) => html`<li>
                <strong>${s.name}</strong> <span class="muted small">(${s.role}, ${s.confidence} match)</span>
                <button class="btn btn-small" data-suggest="${s.person_id}">Link to tree</button>
                <div class="muted small">${s.reason}</div></li>`)}</ul>` : ''}
            ${others.length ? html`<h4>Other names mentioned</h4><p class="small">${others.map((s) => `${s.name} (${s.role})`).join(', ')}</p>` : ''}
          </div>` : ''}

          <div class="section-head">
            <h3>Transcription</h3>
            ${editor ? html`<button class="link-btn" id="edit-text">${d.transcription ? 'Edit' : 'Type it in'}</button>` : ''}
          </div>
          <div id="transcription">
            ${d.transcription ? html`<div class="transcription">${d.transcription}</div>` : html`<p class="muted small">No transcription yet.</p>`}
          </div>

          ${editor ? html`<div class="doc-actions">
            <button class="btn btn-small" id="edit-doc">Edit details</button>
            ${d.is_image && d.people.length ? html`<button class="btn btn-small" id="use-photo">Use as someone's photo</button>` : ''}
            <button class="btn btn-small btn-danger-ghost" id="delete-doc">Delete</button>
          </div>` : ''}
        </div>
      </div>
    </div>`);

  const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const img = $('.viewer-image');
  if (img) img.onclick = () => img.classList.toggle('zoomed');

  if (aiBusy) watchDocument(d.id, refresh);
  if (!editor) return () => stop?.();

  const picker = personPicker($('#people-picker'), { multiple: true, exclude: linkedIds, placeholder: 'Add people...' });
  $('#add-people').onclick = async () => {
    const ids = picker.getIds();
    if (!ids.length) return toast('Choose one or more people first.');
    try {
      await api.post(`/api/documents/${d.id}/people`, { person_ids: ids });
      invalidatePeople();
      refresh();
    } catch (err) {
      showError(err);
    }
  };
  $$('[data-unlink]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api.del(`/api/documents/${d.id}/people/${b.dataset.unlink}`);
        refresh();
      } catch (err) {
        showError(err);
      }
    };
  });
  $$('[data-suggest]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api.post(`/api/documents/${d.id}/people`, { person_id: Number(b.dataset.suggest) });
        refresh();
      } catch (err) {
        showError(err);
      }
    };
  });
  const aiBtn = $('#ai-read');
  if (aiBtn) {
    aiBtn.onclick = async () => {
      busy(aiBtn, true, 'Starting...');
      try {
        await api.post(`/api/documents/${d.id}/ai`);
        setHTML($('#ai-status'), html`<p><span class="spinner"></span> The AI is reading this now. It usually takes under a minute.</p>`);
        watchDocument(d.id, refresh);
      } catch (err) {
        showError(err);
        busy(aiBtn, false);
      }
    };
  }
  $('#edit-text').onclick = () => {
    setHTML($('#transcription'), html`<form class="form" id="text-form">
      <textarea name="transcription" rows="16">${d.transcription}</textarea>
      <div class="form-actions"><button type="button" class="btn" id="cancel-text">Cancel</button>
      <button class="btn btn-primary">Save</button></div></form>`);
    $('#cancel-text').onclick = refresh;
    $('#text-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api.put(`/api/documents/${d.id}`, formData(e.target));
        toast('Saved.', 'success');
        refresh();
      } catch (err) {
        showError(err);
      }
    };
  };
  $('#edit-doc').onclick = () => editDocModal(d, refresh);
  const usePhoto = $('#use-photo');
  if (usePhoto) {
    usePhoto.onclick = () => openModal({
      title: 'Use this photo for...',
      body: html`<p class="muted">The photo will show on their card in the tree.</p>
        <div class="stack">${d.people.map((p) => html`<button class="btn" data-person="${p.id}">${p.name}</button>`)}</div>`,
      onMount(el, close) {
        $$('[data-person]', el).forEach((b) => {
          b.onclick = async () => {
            try {
              await api.put(`/api/people/${b.dataset.person}`, { photo_doc_id: d.id });
              close();
              toast('Photo set.', 'success');
            } catch (err) {
              showError(err);
            }
          };
        });
      },
    });
  }
  $('#delete-doc').onclick = async () => {
    const ok = await confirmDialog(`Delete "${d.title}" for good? The file and its transcription will be removed.`, { okText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.del(`/api/documents/${d.id}`);
      toast('Deleted.', 'success');
      location.hash = nextId ? `#/document/${nextId}` : '#/documents';
    } catch (err) {
      showError(err);
    }
  };
  return () => stop?.();
}

function watchDocument(docId, done) {
  stop?.();
  const controller = new AbortController();
  stop = () => controller.abort();
  (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2500));
      if (controller.signal.aborted) return;
      try {
        const { document } = await api.get(`/api/documents/${docId}`);
        if (!['queued', 'running'].includes(document.ai_status)) {
          if (document.ai_status === 'done') toast('The AI finished reading.', 'success');
          done();
          return;
        }
      } catch {
        return;
      }
    }
  })();
}

async function editDocModal(d, onSaved) {
  const { types } = await api.get('/api/documents/types');
  openModal({
    title: 'Edit document details',
    wide: true,
    body: html`<form class="form">
      <label>Title<input name="title" value="${d.title}"></label>
      <div class="grid-3">
        <label>Kind<select name="doc_type">${Object.entries(types).map(([k, l]) => html`<option value="${k}" ${d.doc_type === k ? 'selected' : ''}>${l}</option>`)}</select></label>
        <label>Date<input name="date_text" value="${d.date_text}" placeholder="12 March 1923, about 1950..."></label>
        <label>Place<input name="place" value="${d.place}"></label>
      </div>
      <label>Notes<textarea name="description" rows="5" placeholder="Who gave it to us, what we know about it...">${d.description}</textarea></label>
      <label class="check"><input type="checkbox" name="is_private" ${d.is_private ? 'checked' : ''}> Private: only signed in family editors can see this</label>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary">Save</button>
      </div></form>`,
    onMount(el, close) {
      $('[data-cancel]', el).onclick = close;
      $('form', el).onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api.put(`/api/documents/${d.id}`, formData(e.target));
          close();
          onSaved();
        } catch (err) {
          showError(err);
        }
      };
    },
  });
}

