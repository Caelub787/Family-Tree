import { api } from '../api.js';
import { isFamily, isEditor, canUseAI, aiReady, canChange } from '../app.js';
import {
  html, setHTML, $, $$, openModal, formData, showError, toast, confirmDialog, personPicker, fileSize, docIcon,
  renderRichText, invalidatePeople, busy, icon, shortDate,
} from '../ui.js';
import { dateField } from '../datefield.js';
import { addPersonToDocModal, mountNotes } from '../docpeople.js';
import { useAsPhotoModal } from '../photo.js';
import {
  authorToggle, wireAuthorToggle, loadAuthors, byNote, byRow, blameHtml,
} from '../authors.js';

let stop = null;

function viewer(d) {
  if (d.is_image && d.view_url) {
    return html`<div class="viewer viewer-image" title="Tap to zoom in and out"><img src="${d.view_url}" alt="${d.title}"></div>`;
  }
  if (d.is_pdf) return html`<iframe class="viewer viewer-pdf" src="${d.file_url}" title="${d.title}"></iframe>`;
  if (d.mime_type.startsWith('audio/')) return html`<div class="viewer viewer-other"><span class="doc-icon big">🎙️</span><audio controls src="${d.file_url}"></audio></div>`;
  if (d.mime_type.startsWith('video/')) return html`<div class="viewer"><video controls playsinline src="${d.file_url}" class="viewer-video"></video></div>`;
  if (d.mime_type === 'text/plain') return html`<iframe class="viewer viewer-pdf" src="${d.file_url}" title="${d.title}"></iframe>`;
  return html`<div class="viewer viewer-other"><span class="doc-icon big">${docIcon(d.doc_type)}</span>
    <p>This kind of file cannot be shown here.</p><a class="btn" href="${d.file_url}?download=1">${icon('download')} Download it</a></div>`;
}

export async function render(app, { params }) {
  stop?.();
  const id = Number(params[0]);
  const [{
    document: d, prev_id: prevId, next_id: nextId, can_edit: canEdit, uploaded_by: uploadedBy, notes = [],
  }, authors] = await Promise.all([api.get(`/api/documents/${id}`), loadAuthors('documents', id)]);
  const fieldsBy = authors?.fields || {};
  const family = isFamily();
  const change = canChange();
  const linkedIds = d.people.map((p) => p.id);
  const suggestions = (d.ai_people || []).filter((s) => s.person_id && !linkedIds.includes(s.person_id));
  const others = (d.ai_people || []).filter((s) => !s.person_id);
  const aiBusy = d.ai_status === 'queued' || d.ai_status === 'running';
  const showAiBox = canUseAI() || d.ai_summary || d.ai_facts?.length;

  setHTML(app, html`
    <div class="page doc-page">
      <div class="doc-topnav">
        <a class="btn btn-ghost btn-small" href="#/documents">${icon('left')} Archive</a>
        <span>
          ${prevId ? html`<a class="icon-btn" href="#/document/${prevId}" aria-label="Previous" title="Previous">${icon('left')}</a>` : ''}
          ${nextId ? html`<a class="icon-btn" href="#/document/${nextId}" aria-label="Next" title="Next">${icon('right')}</a>` : ''}
        </span>
      </div>
      <div class="doc-layout">
        <div class="doc-view">${viewer(d)}
          <div class="muted small doc-file">
            <span>${d.original_name} · ${fileSize(d.size)}</span>
            <a href="${d.file_url}?download=1">Download</a>
            ${d.view_url ? html`<a href="${d.view_url}" target="_blank" rel="noopener">Full size</a>` : ''}
          </div>
        </div>
        <div class="doc-info">
          <div class="doc-kind">${docIcon(d.doc_type)} ${d.doc_type_label}${d.is_private ? html` <span class="badge badge-private">Private</span>` : ''}</div>
          <h1>${d.title}</h1>
          <div class="muted">${[d.date_text, d.place].filter(Boolean).join(' · ')}</div>
          ${authors?.added ? byNote(authors.added, 'Added') : uploadedBy ? html`<div class="muted small">Added by ${uploadedBy}</div>` : ''}
          ${byRow(fieldsBy, [['title', 'Title'], ['doc_type', 'Kind'], ['date_text', 'Date'], ['place', 'Place'], ['is_private', 'Private']])}
          ${canEdit ? html`<div class="action-row" style="margin-top:10px">
            <button class="btn btn-small" id="edit-doc">${icon('edit')} Edit details</button>
            ${d.is_image && (d.view_url || d.thumb_url) && d.people.length ? html`<button class="btn btn-small" id="use-photo">${icon('photo')} Use as their photo</button>` : ''}
            ${isEditor() ? html`<a class="btn btn-small" href="#/history?doc=${d.id}">${icon('refresh')} History</a>` : ''}
            <button class="btn btn-small btn-danger-ghost" id="delete-doc">${icon('trash')} Delete</button>
          </div>` : ''}
          ${authorToggle()}

          ${d.needs_names ? html`<div class="notice notice-who">
            <span class="who-mark">?</span>
            <div><strong>Not everyone in this has a name yet.</strong>
              <div class="small">${change ? 'If you know who someone is, add them below or leave a note.'
                : family ? 'Know who is in it? Let one of the editors know.'
                : html`Know who is in it? <a href="#/login">Sign in</a> to add names or leave a note.`}</div>
              ${change ? html`<button class="btn btn-small" id="names-done" style="margin-top:8px">${icon('check')} Everyone is named now</button>` : ''}</div>
          </div>` : ''}

          <div class="section">
            <h3>Who is in it</h3>
            <div class="chip-row">
              ${d.people.length ? d.people.map((p) => html`<span class="chip ${canEdit ? '' : 'chip-plain'}"><a href="#/person/${p.id}">${p.name}</a>
                ${authors?.tags?.[p.id] ? html`<small class="chip-by" title="Linked by ${authors.tags[p.id].who}">by ${authors.tags[p.id].who}</small>` : ''}
                ${canEdit ? html`<button data-unlink="${p.id}" aria-label="Remove ${p.name}">✕</button>` : ''}</span>`)
                : html`<span class="muted small">No one linked yet.</span>`}
            </div>
            ${change ? html`<div style="margin-top:10px"><div id="people-picker"></div>
              <div class="action-row" style="margin-top:8px">
                <button class="btn btn-small" id="add-people">${icon('link')} Link these people</button>
                <button class="btn btn-small btn-ghost" id="add-new-person">${icon('userPlus')} Someone not on the tree</button>
              </div>
              ${!d.needs_names ? html`<button class="link-btn" id="names-flag" style="margin-top:8px">${icon('question')} Not sure who everyone is? Mark it so family can help</button>` : ''}
            </div>` : ''}
          </div>

          ${family ? html`<div class="section">
            <h3>${icon('note')} Family notes <span class="count" id="notes-count" ${notes.length ? '' : 'hidden'}>${notes.length}</span></h3>
            <div id="doc-notes"></div>
          </div>` : ''}

          ${d.description ? html`<div class="section"><h3>Notes</h3>${authors?.lines?.description
            ? blameHtml(authors.lines.description, { rich: true })
            : html`<div class="prose">${renderRichText(d.description)}</div>`}</div>` : ''}

          ${showAiBox ? html`<div class="ai-box">
            <div class="ai-box-head">
              <h3>${icon('sparkle')} What the AI found</h3>
              ${d.ai_status === 'done'
                ? (isEditor() && aiReady() ? html`<button class="btn btn-small" id="ai-read" data-again="1" ${aiBusy ? 'disabled' : ''}>Read again</button>` : '')
                : (canUseAI() && d.ai_can_read !== false ? html`<button class="btn btn-small" id="ai-read" ${aiBusy ? 'disabled' : ''}>Read it</button>` : '')}
            </div>
            <div id="ai-status">
              ${aiBusy ? html`<p><span class="spinner"></span> The AI is reading this now...</p>` : ''}
              ${d.ai_status === 'done' ? html`<p class="muted small memory-note">${icon('check')} Read${shortDate(d.ai_updated_at) ? ` on ${shortDate(d.ai_updated_at)}` : ''} and saved to the AI's memory. It won't read this file again unless an editor asks it to.</p>` : ''}
              ${d.ai_error && !aiBusy ? html`<div class="notice notice-error small">${d.ai_status === 'done' ? 'Reading it again did not work, so the first reading was kept. ' : ''}${d.ai_error}</div>` : ''}
              ${d.ai_status === 'none' ? html`<p class="muted small">${!aiReady() ? 'The AI is not set up on this site.' : d.ai_can_read === false ? 'The AI can read photos, scans, PDF files and text files, but not this kind of file. Add notes so the family knows what it is.' : 'Not read yet.'}</p>` : ''}
            </div>
            ${d.ai_summary ? html`<div class="prose">${renderRichText(d.ai_summary)}</div>` : ''}
            ${d.ai_facts?.length ? html`<h4>Facts</h4><ul class="facts-list">${d.ai_facts.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
            ${change && suggestions.length > 1 ? html`<button class="btn btn-small btn-primary" id="link-all" style="margin-top:6px">${icon('link')} Link all ${suggestions.length} people it found</button>` : ''}
            ${family && suggestions.length ? html`<h4>People the AI thinks are in it</h4>
              <ul class="suggest-list">${suggestions.map((s) => html`<li>
                <div><strong>${s.name}</strong> <span class="muted small">(${s.role}, ${s.confidence} match)</span></div>
                <div class="muted small">${s.reason}</div>
                <button class="btn btn-small" data-suggest="${s.person_id}" style="margin-top:6px">${icon('link')} Link to the tree</button></li>`)}</ul>` : ''}
            ${others.length ? html`<h4>Names in it that aren't on the tree</h4>
              <ul class="suggest-list">${others.map((s, i) => html`<li>
                <div><strong>${s.name}</strong> <span class="muted small">(${s.role})</span></div>
                ${s.reason ? html`<div class="muted small">${s.reason}</div>` : ''}
                ${change ? html`<button class="btn btn-small" data-add-name="${i}" style="margin-top:6px">${icon('userPlus')} Add to the tree</button>` : ''}</li>`)}</ul>` : ''}
          </div>` : ''}

          <div class="section">
            <div class="section-head">
              <h3>Written out</h3>
              ${canEdit ? html`<button class="link-btn" id="edit-text">${d.transcription ? 'Edit' : 'Type it in'}</button>` : ''}
            </div>
            <div id="transcription">
              ${d.transcription
                ? (authors?.lines?.transcription ? html`<div class="transcription transcription-blame">${blameHtml(authors.lines.transcription)}</div>` : html`<div class="transcription">${d.transcription}</div>`)
                : html`<p class="muted small">Nobody has typed this one out yet.</p>`}
            </div>
          </div>
        </div>
      </div>
    </div>`);

  const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  wireAuthorToggle(refresh);
  const img = $('.viewer-image');
  if (img) img.onclick = () => img.classList.toggle('zoomed');

  if (aiBusy) watchDocument(d.id, refresh);
  if (family) {
    mountNotes($('#doc-notes'), d.id, notes, {
      canAdd: change,
      onChange: (list) => {
        const count = $('#notes-count');
        if (!count) return;
        count.textContent = String(list.length);
        count.hidden = !list.length;
      },
    });
  }

  if (change) {
    const setNeedsNames = async (value) => {
      try {
        await api.put(`/api/documents/${d.id}/needs-names`, { value });
        toast(value ? 'Marked. It shows under "Needs sorting" so family can help.' : 'Thanks! Marked as all named.', 'success');
        refresh();
      } catch (err) {
        showError(err);
      }
    };
    $('#names-done')?.addEventListener('click', () => setNeedsNames(false));
    $('#names-flag')?.addEventListener('click', () => setNeedsNames(true));
    $('#add-new-person').onclick = () => addPersonToDocModal({ docId: d.id, onDone: refresh });
    $$('[data-add-name]').forEach((b) => {
      b.onclick = () => addPersonToDocModal({ name: others[Number(b.dataset.addName)].name, docId: d.id, onDone: refresh });
    });
    $('#link-all')?.addEventListener('click', async () => {
      try {
        await api.post(`/api/documents/${d.id}/people`, { person_ids: suggestions.map((s) => s.person_id) });
        invalidatePeople();
        toast('Linked everyone it found.', 'success');
        refresh();
      } catch (err) {
        showError(err);
      }
    });
    const picker = personPicker($('#people-picker'), { multiple: true, exclude: linkedIds, placeholder: 'Add people by name...' });
    $('#add-people').onclick = async () => {
      const ids = picker.getIds();
      if (!ids.length) return toast('Type a name and pick someone first.');
      try {
        await api.post(`/api/documents/${d.id}/people`, { person_ids: ids });
        invalidatePeople();
        refresh();
      } catch (err) {
        showError(err);
      }
    };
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
  }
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
  const aiBtn = $('#ai-read');
  if (aiBtn) {
    aiBtn.onclick = async () => {
      const again = !!aiBtn.dataset.again;
      if (again) {
        const when = shortDate(d.ai_updated_at);
        const ok = await confirmDialog(`The AI already read this${when ? ` on ${when}` : ''} and saved what it found. Reading it again sends the file to the AI again, which costs money. Only do this if the first reading looks wrong.`,
          { okText: 'Read it again', title: 'Read this again?' });
        if (!ok) return;
      }
      busy(aiBtn, true, 'Starting...');
      try {
        const r = await api.post(`/api/documents/${d.id}/ai`, again ? { force: true } : {});
        if (r.status === 'remembered') {
          toast('The AI already read this exact file before, so it used what it saved. No cost.', 'success', 6000);
          refresh();
          return;
        }
        setHTML($('#ai-status'), html`<p><span class="spinner"></span> The AI is reading this now. It usually takes under a minute.</p>`);
        watchDocument(d.id, refresh);
      } catch (err) {
        showError(err);
        busy(aiBtn, false);
      }
    };
  }
  if (!canEdit) return () => stop?.();

  $('#edit-text').onclick = () => {
    setHTML($('#transcription'), html`<form class="form" id="text-form" data-live-hold>
      <textarea name="transcription" rows="14">${d.transcription}</textarea>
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
  if (usePhoto) usePhoto.onclick = () => useAsPhotoModal(d, d.people);
  $('#delete-doc').onclick = async () => {
    const ok = await confirmDialog(`Delete "${d.title}" for good? The file and what was typed out from it will be removed.`, { okText: 'Delete', danger: true });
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
    title: 'Edit details',
    wide: true,
    body: html`<form class="form">
      <label>Title<input name="title" value="${d.title}"></label>
      <label>Kind<select name="doc_type">${Object.entries(types).map(([k, l]) => html`<option value="${k}" ${d.doc_type === k ? 'selected' : ''}>${l}</option>`)}</select></label>
      <div class="grid-2">
        <div class="field"><span class="field-label">Date</span>${dateField('date_text', d.date_text, { placeholder: 'When is it from?' })}</div>
        <label>Place<input name="place" value="${d.place}"></label>
      </div>
      <label>Notes<textarea name="description" rows="4" placeholder="Who gave it to us, what we know about it...">${d.description}</textarea></label>
      <label class="check"><input type="checkbox" name="is_private" ${d.is_private ? 'checked' : ''}><span>Private
        <span class="hint">Only signed in family can see it.</span></span></label>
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
