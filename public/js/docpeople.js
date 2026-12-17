// Pieces shared by a paper's page and the "go through them one at a time" page:
// adding someone named in a paper to the tree, and the family notes thread.
import { api } from './api.js';
import { html, setHTML, $, $$, openModal, formData, busy, showError, toast, personPicker, invalidatePeople, icon, shortDate } from './ui.js';
import { personFields, wirePersonFields, guessFields } from './forms.js';

const CONNECT = {
  '': 'Not connected yet',
  child: 'A child of',
  parent: 'A parent of',
  sibling: 'A brother or sister of',
  spouse: 'A husband, wife or partner of',
};

function splitName(name) {
  const words = String(name || '').replace(/\s+/g, ' ').trim().split(' ');
  if (words.length < 2) return { first_name: words[0] || '', last_name: '' };
  const last = words.pop();
  return { first_name: words.join(' '), last_name: last };
}

// Add a new person to the tree and link them to a paper or photo.
// name prefills the form (for names the AI found that aren't on the tree yet).
export function addPersonToDocModal({ name = '', docId, onDone } = {}) {
  openModal({
    title: name ? `Add ${name} to the tree` : 'Add someone new',
    wide: true,
    body: html`<form class="form">
      ${personFields(splitName(name))}
      <div class="form-section">
        <h3 class="form-section-title">Where do they go on the tree?</h3>
        <p class="muted small">Skip this if you don't know yet. They'll still be linked to this photo.</p>
        <label>They are...<select name="relation">${Object.entries(CONNECT).map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select></label>
        <div class="connect-to" hidden><label>Who?<div class="connect-picker"></div></label>
          ${guessFields()}</div>
      </div>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Add to the tree</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wirePersonFields(form);
      $('[data-cancel]', el).onclick = close;
      const picker = personPicker($('.connect-picker', el));
      const guessBox = $('input[name=guess]', form);
      guessBox.addEventListener('change', () => {
        $('.guess-note', form).hidden = !guessBox.checked;
      });
      form.elements.relation.addEventListener('change', () => {
        $('.connect-to', form).hidden = !form.elements.relation.value;
      });
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', form);
        const data = formData(form);
        const body = { ...data };
        delete body.relation;
        delete body.guess;
        delete body.guess_note;
        if (data.relation) {
          const relative = picker.getIds()[0];
          if (!relative) return showError(new Error('Pick who they are connected to, or choose "Not connected yet".'));
          Object.assign(body, { relation: data.relation, relative_id: relative, guess: !!data.guess, guess_note: data.guess ? data.guess_note : '' });
        }
        busy(btn, true, 'Adding...');
        try {
          const { id } = await api.post('/api/people', body);
          if (docId) await api.post(`/api/documents/${docId}/people`, { person_id: id });
          invalidatePeople();
          close();
          toast('Added to the tree.', 'success');
          onDone?.(id);
        } catch (err) {
          showError(err);
          busy(btn, false);
        }
      };
    },
  });
}

export function notesHtml(notes, { canAdd }) {
  return html`<div class="notes-thread">
    ${notes.length ? notes.map((n) => html`<div class="note">
      <div class="note-head"><strong>${n.author || 'Family'}</strong><span class="muted small">${shortDate(n.created_at)}</span>
        ${n.can_delete ? html`<button type="button" class="link-btn danger" data-del-note="${n.id}">Delete</button>` : ''}</div>
      <div class="note-text">${n.text}</div>
    </div>`) : html`<p class="muted small">No notes yet.</p>`}
    ${canAdd ? html`<form class="note-form">
      <textarea name="text" rows="2" placeholder="Add a note: who you think is in it, where it was taken, a memory..."></textarea>
      <button class="btn btn-small btn-primary" type="submit">${icon('note')} Add note</button>
    </form>` : ''}
  </div>`;
}

// Draws the notes into box and keeps it working after each change.
export function mountNotes(box, docId, notes, { canAdd, onChange } = {}) {
  let first = true;
  const draw = (list) => {
    setHTML(box, notesHtml(list, { canAdd }));
    if (!first) onChange?.(list);
    first = false;
    const form = $('.note-form', box);
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const { text } = formData(form);
        if (!text.trim()) return;
        busy($('button', form), true, 'Saving...');
        try {
          const r = await api.post(`/api/documents/${docId}/notes`, { text });
          draw(r.notes);
        } catch (err) {
          showError(err);
          busy($('button', form), false);
        }
      };
    }
    $$('[data-del-note]', box).forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await api.del(`/api/documents/${docId}/notes/${b.dataset.delNote}`);
          draw(r.notes);
        } catch (err) {
          showError(err);
        }
      };
    });
  };
  draw(notes);
}
