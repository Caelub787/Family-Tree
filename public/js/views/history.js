// Change history for editors: every change anyone made, what was different,
// and a way to undo it or go back to how something was.
import { api } from '../api.js';
import {
  html, setHTML, $, $$, openModal, confirmDialog, showError, toast, icon, avatar, timeAgo, busy, getPeopleList, plural,
} from '../ui.js';

function whenText(at) {
  let s = String(at || '');
  if (/^\d{4}-\d\d-\d\d \d/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function itemHtml(c) {
  return html`<article class="hist-item ${c.undone ? 'is-undone' : ''}" data-id="${c.id}">
    <div class="hist-top">
      ${avatar({ display_name: c.who }, 'xs')}
      <strong class="hist-who">${c.who}</strong>
      <span class="muted small" title="${whenText(c.at)}">${timeAgo(c.at)}</span>
      ${c.undone ? html`<span class="pill pill-undone">Undone</span>` : ''}
    </div>
    <div class="hist-title">${c.title}</div>
    ${c.lines.length ? html`<ul class="hist-lines">${c.lines.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
    <div class="hist-actions">
      <button type="button" class="btn btn-small" data-detail="${c.id}">See what changed</button>
      ${c.can_undo ? html`<button type="button" class="btn btn-small btn-ghost" data-undo="${c.id}">${icon('refresh')} Undo</button>` : ''}
    </div>
  </article>`;
}

function notesModal(title, notes) {
  openModal({
    title,
    body: html`<p>Most of it went back. A few parts were left as they are:</p>
      <ul class="hist-notes">${notes.map((n) => html`<li>${n}</li>`)}</ul>
      <div class="form-actions"><button class="btn btn-primary" data-ok>Okay</button></div>`,
    onMount(el, close) {
      $('[data-ok]', el).onclick = close;
    },
  });
}

async function undo(c, onDone) {
  const ok = await confirmDialog(html`Undo "${c.title}"? Everything it changed goes back to how it was before.
    If someone changed the same thing again after, that part is left alone so their work isn't lost.`,
  { okText: 'Undo it', title: 'Undo this change?' });
  if (!ok) return;
  try {
    const r = await api.post(`/api/history/${c.id}/undo`);
    if (r.notes?.length) notesModal('Undone', r.notes);
    else toast(r.changed ? 'Undone.' : 'There was nothing left to undo.', 'success');
    onDone();
  } catch (err) {
    showError(err);
  }
}

async function detailModal(id, onDone) {
  let data;
  try {
    data = await api.get(`/api/history/${id}`);
  } catch (err) {
    showError(err);
    return;
  }
  const c = data.change;
  openModal({
    title: 'What changed',
    wide: true,
    body: html`
      <div class="hist-detail-head">
        ${avatar({ display_name: c.who }, 'sm')}
        <div><strong>${c.who}</strong><div class="muted small">${whenText(c.at)}</div></div>
      </div>
      <h3 class="hist-detail-title">${c.title}</h3>
      ${c.undone ? html`<p class="notice small">This change was undone.</p>` : ''}
      <div class="hist-entries">
        ${data.entries.map((e) => html`<div class="hist-entry">
          ${e.what !== c.title ? html`<div class="hist-entry-what">${e.what}</div>` : ''}
          ${e.fields.length ? html`<div class="hist-fields">${e.fields.map((f) => html`<div class="hist-field">
            <div class="hist-field-label">${f.label}</div>
            <div class="hist-diff">
              <div class="hist-before"><span class="hist-tag">Before</span>${f.before ? html`<span class="hist-val">${f.before}</span>` : html`<span class="muted">(empty)</span>`}</div>
              <div class="hist-after"><span class="hist-tag">After</span>${f.after ? html`<span class="hist-val">${f.after}</span>` : html`<span class="muted">(empty)</span>`}</div>
            </div>
          </div>`)}</div>` : ''}
          ${e.can_restore && e.fields.length ? html`<button type="button" class="link-btn" data-restore="${e.id}">${icon('refresh')} Go back to how it was before this</button>` : ''}
        </div>`)}
        ${data.more ? html`<p class="muted small">And ${plural(data.more, 'more small change')} like these.</p>` : ''}
        ${!data.entries.length ? html`<p class="muted">Only behind the scenes details changed here.</p>` : ''}
      </div>
      <div class="form-actions">
        <button type="button" class="btn" data-close-detail>Close</button>
        ${c.can_undo ? html`<button type="button" class="btn btn-primary" data-undo-all>${icon('refresh')} Undo this whole change</button>` : ''}
      </div>`,
    onMount(el, close) {
      $('[data-close-detail]', el).onclick = close;
      const all = $('[data-undo-all]', el);
      if (all) {
        all.onclick = () => {
          close();
          undo(c, onDone);
        };
      }
      $$('[data-restore]', el).forEach((b) => {
        b.onclick = async () => {
          const ok = await confirmDialog('Put this back to how it was before this change? Only the parts listed here change. Anything else stays as it is now.',
            { okText: 'Put it back', title: 'Go back to the earlier version?' });
          if (!ok) return;
          busy(b, true, 'Putting it back...');
          try {
            const r = await api.post(`/api/history/entries/${b.dataset.restore}/restore`);
            toast(r.changed ? 'Put back the earlier version.' : 'It already looks like that.', 'success');
            close();
            onDone();
          } catch (err) {
            showError(err);
            busy(b, false);
          }
        };
      });
    },
  });
}

export async function render(app, { query }) {
  const person = query.get('person') || '';
  const doc = query.get('doc') || '';
  const user = query.get('user') || '';
  const params = new URLSearchParams();
  if (person) params.set('person', person);
  if (doc) params.set('doc', doc);
  if (user) params.set('user', user);
  const [data, people, paper] = await Promise.all([
    api.get(`/api/history?${params}`),
    person ? getPeopleList().catch(() => []) : [],
    doc ? api.get(`/api/documents/${doc}`).catch(() => null) : null,
  ]);
  const personName = person ? (people.find((p) => String(p.id) === person)?.display_name || 'this person') : '';
  const paperName = doc ? (paper?.document?.title || 'this paper') : '';
  const items = [...data.items];
  let next = data.next;
  const back = person ? `#/person/${person}` : doc ? `#/document/${doc}` : '';
  const withParam = (key, value) => {
    const q = new URLSearchParams(params);
    if (value) q.set(key, value);
    else q.delete(key);
    const s = q.toString();
    return `#/history${s ? `?${s}` : ''}`;
  };

  setHTML(app, html`
    <div class="page narrow history-page">
      ${back ? html`<a class="btn btn-ghost btn-small" href="${back}">${icon('left')} Back</a>` : ''}
      <div class="page-head"><h1>Change history</h1></div>
      <p class="muted">Every change anyone makes is saved here. Tap one to see exactly what was different, or undo it if it was a mistake.</p>
      <div class="hist-filters">
        ${person ? html`<a class="chip chip-filter" href="${withParam('person', '')}">Only ${personName} <span aria-hidden="true">✕</span></a>` : ''}
        ${doc ? html`<a class="chip chip-filter" href="${withParam('doc', '')}">Only "${paperName}" <span aria-hidden="true">✕</span></a>` : ''}
        ${data.people_who_edited.length > 1 || user ? html`<label class="hist-user">Changes by
          <select id="hist-user" data-live-ignore>
            <option value="">Everyone</option>
            ${data.people_who_edited.map((u) => html`<option value="${u.id}" ${String(u.id) === user ? 'selected' : ''}>${u.name}</option>`)}
          </select></label>` : ''}
      </div>
      <div class="hist-list" id="hist-list">
        ${items.length ? items.map(itemHtml) : html`<div class="empty-state"><p class="muted">No changes saved yet${person || doc || user ? ' for this' : ''}.</p></div>`}
      </div>
      <div class="hist-more"><button type="button" class="btn" id="hist-more" ${next ? '' : 'hidden'}>Load older changes</button></div>
    </div>`);

  const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const byId = (id) => items.find((c) => c.id === Number(id));
  const wire = (root) => {
    $$('[data-detail]', root).forEach((b) => {
      b.onclick = () => detailModal(Number(b.dataset.detail), refresh);
    });
    $$('[data-undo]', root).forEach((b) => {
      b.onclick = () => undo(byId(b.dataset.undo), refresh);
    });
  };
  wire(app);
  const sel = $('#hist-user');
  if (sel) sel.onchange = () => { location.hash = withParam('user', sel.value); };
  const more = $('#hist-more');
  more.onclick = async () => {
    busy(more, true, 'Loading...');
    try {
      const q = new URLSearchParams(params);
      q.set('before', next);
      const r = await api.get(`/api/history?${q}`);
      items.push(...r.items);
      next = r.next;
      const box = document.createElement('div');
      setHTML(box, r.items.map(itemHtml));
      wire(box);
      $('#hist-list').append(...box.children);
      busy(more, false);
      more.hidden = !next;
    } catch (err) {
      showError(err);
      busy(more, false);
    }
  };
}

// Someone else made a change: show it at the top, unless you have scrolled
// back through older changes, where redrawing would lose your place.
export function live() {
  return $$('#hist-list .hist-item').length > 30 ? 'skip' : false;
}
