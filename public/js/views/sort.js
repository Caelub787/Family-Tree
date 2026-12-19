// Go through photos and papers one at a time and say who is in each one.
// Works on a batch you just uploaded, or on everything that still needs names.
import { api } from '../api.js';
import { isFamily, canChange } from '../app.js';
import {
  html, setHTML, $, $$, personPicker, showError, icon, plural, docIcon, invalidatePeople, formData, busy,
} from '../ui.js';
import { dateField } from '../datefield.js';
import { addPersonToDocModal, mountNotes } from '../docpeople.js';
import { useAsPhotoModal } from '../photo.js';

export async function render(app, { query }) {
  const fromBatch = query.get('batch') === '1';
  let ids = [];
  if (fromBatch) {
    try {
      ids = JSON.parse(sessionStorage.getItem('sort-batch') || '[]').map(Number).filter(Boolean);
    } catch {
      ids = [];
    }
  }
  if (!ids.length) {
    const data = await api.get('/api/documents?unsorted=1&sort=oldest_added&limit=500');
    ids = data.items.map((d) => d.id);
  }
  // Remember which item you were on by its id, not its place in the list:
  // the list of things still needing names shrinks as you go.
  const posKey = `sort-at-${fromBatch ? 'batch' : 'queue'}`;
  const st = { i: Math.max(0, ids.indexOf(Number(sessionStorage.getItem(posKey)))), done: 0 };
  const savePos = () => { if (ids[st.i]) sessionStorage.setItem(posKey, String(ids[st.i])); };

  if (!ids.length) {
    setHTML(app, html`<div class="page narrow"><div class="empty-hero">
      <span class="big-check">${icon('check')}</span>
      <h1>Nothing to sort</h1>
      <p class="muted">Every photo and paper has someone linked to it. When you upload more, you can go through them here.</p>
      <div class="action-row center-row">
        <a class="btn btn-primary" href="#/upload">${icon('camera')} Add photos</a>
        <a class="btn" href="#/documents">Back to the archive</a>
      </div></div></div>`);
    return;
  }

  async function finish() {
    sessionStorage.removeItem(posKey);
    if (fromBatch) sessionStorage.removeItem('sort-batch');
    const left = (await api.get('/api/documents?unsorted=1&limit=1').catch(() => null))?.total || 0;
    setHTML(app, html`<div class="page narrow"><div class="empty-hero">
      <span class="big-check">${icon('check')}</span>
      <h1>All done!</h1>
      <p class="muted">You went through ${plural(ids.length, 'item')}.
        ${left ? html`${plural(left, 'item still needs', 'items still need')} names. They wait under "Needs sorting" in the archive whenever someone figures them out.` : 'Everything in the archive has names now.'}</p>
      <div class="action-row center-row">
        ${left ? html`<a class="btn btn-primary" href="#/sort">${icon('stack')} Keep going</a>` : ''}
        <a class="btn" href="#/documents">Back to the archive</a>
        <a class="btn btn-ghost" href="#/upload">${icon('camera')} Add more</a>
      </div></div></div>`);
  }

  async function step() {
    if (st.i >= ids.length) return finish();
    if (st.i < 0) st.i = 0;
    savePos();
    const id = ids[st.i];
    let data;
    try {
      data = await api.get(`/api/documents/${id}`);
    } catch (err) {
      // Deleted since the list was made: skip it.
      if (err.status === 404) {
        ids.splice(st.i, 1);
        return step();
      }
      throw err;
    }
    const { document: d, can_edit: canEdit, notes = [] } = data;
    draw(d, canEdit, notes);
    // The next photo slides in from the side you moved toward.
    if (st.dir) $('.sort-card', app)?.classList.add(st.dir > 0 ? 'slide-next' : 'slide-back');
    st.dir = 0;
  }

  function draw(d, canEdit, notes) {
    const pct = Math.round((st.i / ids.length) * 100);
    const linkedIds = d.people.map((p) => p.id);
    const suggestions = (d.ai_people || []).filter((s) => s.person_id && !linkedIds.includes(s.person_id));
    const others = (d.ai_people || []).filter((s) => !s.person_id);
    const picture = d.view_url || d.thumb_url;
    // Keep what was typed when the page redraws after adding someone.
    const kept = st.keep?.id === d.id ? st.keep : null;
    st.keep = null;
    const v = kept?.details || { title: d.title, date_text: d.date_text || '', place: d.place || '' };
    const unsure = kept ? kept.unsure : d.needs_names;
    setHTML(app, html`
      <div class="page narrow sort-page">
        <div class="sort-top">
          <a class="btn btn-ghost btn-small" href="#/documents">${icon('left')} Done for now</a>
          <span class="sort-count">${st.i + 1} of ${ids.length}</span>
        </div>
        <div class="progress sort-progress"><div style="width:${pct}%"></div></div>
        <div class="sort-card">
          <div class="sort-image">
            ${d.is_image && picture
              ? html`<img src="${picture}" alt="${d.title}">`
              : html`<div class="sort-file"><span class="doc-icon big">${docIcon(d.doc_type)}</span><a class="btn btn-small" href="${d.file_url}" target="_blank" rel="noopener">Open it</a></div>`}
          </div>
          <div class="sort-body">
            <div class="sort-title">
              <h2>${d.title}</h2>
              <a class="small" href="#/document/${d.id}">Full page</a>
            </div>
            ${d.date_text || d.place ? html`<div class="muted small">${[d.date_text, d.place].filter(Boolean).join(' · ')}</div>` : ''}

            <h3 class="sort-h">Who is in it?</h3>
            <div class="chip-row" id="who-chips">
              ${d.people.length ? d.people.map((p) => html`<span class="chip"><a href="#/person/${p.id}">${p.name}</a>
                <button type="button" data-unlink="${p.id}" aria-label="Remove ${p.name}">✕</button></span>`)
                : html`<span class="muted small">No one yet. Add as many people as are in it.</span>`}
            </div>
            <div id="who-picker" class="sort-picker"></div>
            ${suggestions.length ? html`<div class="ai-chips"><span class="muted small">${icon('sparkle')} The AI thinks these people are in it:</span>
              ${suggestions.map((s) => html`<button type="button" class="chip chip-add" data-suggest="${s.person_id}">${icon('plus')} ${s.name}</button>`)}</div>` : ''}
            ${others.length ? html`<div class="ai-chips"><span class="muted small">Names in it that aren't on the tree yet:</span>
              ${others.map((s, i) => html`<button type="button" class="chip chip-new" data-add-name="${i}">${icon('userPlus')} ${s.name}</button>`)}</div>` : ''}
            <div class="action-row">
              <button type="button" class="btn btn-small btn-ghost" id="add-new">${icon('userPlus')} Someone not on the tree yet</button>
              ${d.is_image && picture && d.people.length ? html`<button type="button" class="btn btn-small btn-ghost" id="as-photo">${icon('photo')} Make it their profile photo</button>` : ''}
            </div>
            <label class="check sort-unsure"><input type="checkbox" id="not-sure" ${unsure ? 'checked' : ''}><span>${icon('question')} Not sure who everyone is yet
              <span class="hint">It stays in the "Needs sorting" pile so someone else can help.</span></span></label>

            ${canEdit ? html`<details class="more"><summary>Title, date and place</summary>
              <form class="form" id="sort-details">
                <label>Title<input name="title" value="${v.title}"></label>
                <div class="grid-2">
                  <div class="field"><span class="field-label">Date</span>${dateField('date_text', v.date_text, { placeholder: 'When is it from?' })}</div>
                  <label>Place<input name="place" value="${v.place}"></label>
                </div>
              </form></details>` : ''}

            <h3 class="sort-h">${icon('note')} Notes</h3>
            <div id="sort-notes"></div>
          </div>
        </div>
        <div class="sort-nav">
          <button type="button" class="btn" id="back" ${st.i === 0 ? 'disabled' : ''} aria-label="Back">${icon('left')}</button>
          <button type="button" class="btn btn-ghost" id="skip">Skip for now</button>
          <button type="button" class="btn btn-primary" id="next">${st.i + 1 === ids.length ? 'Save and finish' : 'Save and next'} ${icon('right')}</button>
        </div>
      </div>`);

    mountNotes($('#sort-notes'), d.id, notes, { canAdd: canChange() });
    if (kept?.note) {
      const box = $('#sort-notes textarea');
      if (box) box.value = kept.note;
    }
    const reload = () => {
      const details = $('#sort-details');
      st.keep = {
        id: d.id,
        details: details ? formData(details) : null,
        unsure: $('#not-sure')?.checked,
        note: $('#sort-notes textarea')?.value || '',
      };
      return step().catch(showError);
    };
    const go = (delta) => {
      st.keep = null;
      st.i += delta;
      st.dir = delta;
      step().catch(showError);
    };

    const link = async (personIds) => {
      try {
        await api.post(`/api/documents/${d.id}/people`, { person_ids: personIds });
        invalidatePeople();
        reload();
      } catch (err) {
        showError(err);
      }
    };
    personPicker($('#who-picker'), {
      exclude: linkedIds,
      placeholder: 'Type a name to add someone...',
      onPick: (pid) => link([pid]),
    });
    $$('[data-suggest]', app).forEach((b) => {
      b.onclick = () => link([Number(b.dataset.suggest)]);
    });
    $$('[data-add-name]', app).forEach((b) => {
      b.onclick = () => addPersonToDocModal({ name: others[Number(b.dataset.addName)].name, docId: d.id, onDone: reload });
    });
    $('#add-new').onclick = () => addPersonToDocModal({ docId: d.id, onDone: reload });
    $('#as-photo')?.addEventListener('click', () => useAsPhotoModal(d, d.people, { onSaved: () => {} }));
    $$('[data-unlink]', app).forEach((b) => {
      b.onclick = async () => {
        try {
          await api.del(`/api/documents/${d.id}/people/${b.dataset.unlink}`);
          reload();
        } catch (err) {
          showError(err);
        }
      };
    });

    $('#back').onclick = () => go(-1);
    $('#skip').onclick = () => go(1);
    $('#next').onclick = async (e) => {
      const btn = e.currentTarget;
      busy(btn, true, 'Saving...');
      try {
        const unsure = $('#not-sure').checked;
        if (unsure !== !!d.needs_names) await api.put(`/api/documents/${d.id}/needs-names`, { value: unsure });
        const details = $('#sort-details');
        if (details) {
          const v = formData(details);
          if (v.title.trim() && (v.title !== d.title || v.date_text !== (d.date_text || '') || v.place !== (d.place || ''))) {
            await api.put(`/api/documents/${d.id}`, v);
          }
        }
        st.done++;
        go(1);
      } catch (err) {
        showError(err);
        busy(btn, false);
      }
    };
  }

  await step();
}
