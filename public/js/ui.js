import { api } from './api.js';

/* ---------- Safe HTML building ---------- */

class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export const raw = (s) => new Raw(String(s ?? ''));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderValue(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderValue).join('');
  return esc(v);
}

// html`<p>${userText}</p>` escapes everything you put in, unless wrapped in raw().
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += renderValue(values[i]);
  });
  return new Raw(out);
}

export function setHTML(el, content) {
  el.innerHTML = content instanceof Raw || Array.isArray(content) ? renderValue(content) : String(content ?? '');
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------- Little bits of text ---------- */

export function fileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function plural(n, word, many = `${word}s`) {
  return `${n} ${n === 1 ? word : many}`;
}

export const SEX_LABEL = { M: 'Male', F: 'Female', U: 'Unknown' };

/* ---------- Toasts ---------- */

export function toast(message, kind = 'info', ms = 4000) {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

export function showError(err) {
  toast(err?.message || String(err), 'error', 6000);
}

/* ---------- Modals ---------- */

export function openModal({ title, body, wide = false, onMount, onClose }) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  setHTML(wrap, html`
    <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="modal-head">
        <h2>${title}</h2>
        <button class="icon-btn" data-close aria-label="Close">✕</button>
      </div>
      <div class="modal-body">${body}</div>
    </div>`);
  root.appendChild(wrap);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) close();
  });
  $('[data-close]', wrap).addEventListener('click', close);
  const modal = $('.modal', wrap);
  onMount?.(modal, close);
  setTimeout(() => $('input:not([type=hidden]):not([type=checkbox]), textarea, select', modal)?.focus(), 30);
  return { el: modal, close };
}

export function closeAllModals() {
  document.getElementById('modal-root').innerHTML = '';
}

export function confirmDialog(message, { okText = 'Yes, go ahead', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    openModal({
      title: 'Please confirm',
      body: html`<p>${message}</p>
        <div class="form-actions">
          <button class="btn" data-no>Cancel</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${okText}</button>
        </div>`,
      onMount(el, close) {
        $('[data-no]', el).onclick = close;
        $('[data-yes]', el).onclick = () => {
          answer = true;
          close();
        };
      },
      onClose: () => resolve(answer),
    });
  });
}

// Reads all named fields of a form into a plain object. Checkboxes become true/false.
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = el.value;
  }
  return out;
}

export function busy(button, on, text = 'Working...') {
  if (!button) return;
  if (on) {
    button.dataset.label = button.textContent;
    button.textContent = text;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

/* ---------- People list cache and picker ---------- */

let peopleCache = null;
export async function getPeopleList(force = false) {
  if (!peopleCache || force) peopleCache = (await api.get('/api/people')).people;
  return peopleCache;
}
export function invalidatePeople() {
  peopleCache = null;
}

// A search box that lets you choose a person from the tree.
// Returns { getIds(), clear() }. With multiple: true, chosen people show as chips.
export function personPicker(container, { multiple = false, exclude = [], placeholder = 'Type a name...', onPick, initial = [] } = {}) {
  setHTML(container, html`
    <div class="picker">
      <div class="picker-chips"></div>
      <input type="text" class="picker-input" placeholder="${placeholder}" autocomplete="off">
      <div class="picker-list" hidden></div>
    </div>`);
  const input = $('.picker-input', container);
  const list = $('.picker-list', container);
  const chips = $('.picker-chips', container);
  let chosen = [...initial];
  let people = [];
  getPeopleList().then((p) => {
    people = p;
    drawChips();
  });

  function drawChips() {
    if (!multiple) return;
    setHTML(chips, chosen.map((id) => {
      const p = people.find((x) => x.id === id);
      return html`<span class="chip">${p ? p.display_name : `#${id}`}<button type="button" data-remove="${id}" aria-label="Remove">✕</button></span>`;
    }));
    $$('[data-remove]', chips).forEach((b) => {
      b.onclick = () => {
        chosen = chosen.filter((x) => x !== Number(b.dataset.remove));
        drawChips();
      };
    });
  }

  function drawList() {
    const q = input.value.trim().toLowerCase();
    const matches = people
      .filter((p) => !exclude.includes(p.id) && !chosen.includes(p.id))
      .filter((p) => !q || `${p.full_name} ${p.display_name}`.toLowerCase().includes(q))
      .slice(0, 30);
    if (!matches.length) {
      setHTML(list, html`<div class="picker-empty">${people.length ? 'No one matches that name.' : 'No people in the tree yet.'}</div>`);
    } else {
      setHTML(list, matches.map((p) => html`<button type="button" class="picker-item" data-id="${p.id}">
        <strong>${p.full_name}</strong> <span class="muted">${p.life_span}</span></button>`));
    }
    list.hidden = false;
    $$('.picker-item', list).forEach((b) => {
      b.onmousedown = (e) => {
        e.preventDefault();
        const id = Number(b.dataset.id);
        if (multiple) {
          chosen.push(id);
          input.value = '';
          drawChips();
          drawList();
        } else {
          chosen = [id];
          input.value = people.find((p) => p.id === id)?.full_name || '';
          list.hidden = true;
        }
        onPick?.(id);
      };
    });
  }

  input.addEventListener('focus', drawList);
  input.addEventListener('input', () => {
    if (!multiple) chosen = [];
    drawList();
  });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 150));
  return {
    getIds: () => [...chosen],
    clear() {
      chosen = [];
      input.value = '';
      drawChips();
    },
  };
}

/* ---------- Turning AI answers into safe HTML ---------- */

function inline(text) {
  let s = esc(text);
  s = s.replace(/\[\[(person|doc):(\d+)\|([^\]]+)\]\]/g, (_m, kind, id, label) =>
    `<a href="#/${kind === 'doc' ? 'document' : 'person'}/${id}" class="ref-${kind}">${label}</a>`);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return s;
}

export function renderRichText(text) {
  const blocks = String(text || '').replace(/\r/g, '').split(/\n{2,}/);
  const out = blocks.map((block) => {
    const lines = block.split('\n');
    if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
    }
    if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`;
    }
    if (/^#{1,4}\s/.test(lines[0])) {
      const head = `<h4>${inline(lines[0].replace(/^#+\s*/, ''))}</h4>`;
      return head + (lines.length > 1 ? `<p>${lines.slice(1).map(inline).join('<br>')}</p>` : '');
    }
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  });
  return raw(out.join(''));
}

/* ---------- Document thumbnails ---------- */

const TYPE_ICON = {
  photo: '🖼️', letter: '✉️', newspaper: '📰', certificate: '📜', record: '📋', military: '🎖️',
  immigration: '🚢', church: '⛪', book: '📖', card: '💌', audio: '🎙️', other: '📄',
};

export function docIcon(type) {
  return TYPE_ICON[type] || '📄';
}

export function docCard(d, { showPeople = true } = {}) {
  return html`
    <a class="doc-card" href="#/document/${d.id}">
      <div class="doc-thumb">
        ${d.thumb_url ? html`<img src="${d.thumb_url}" alt="" loading="lazy">` : html`<span class="doc-icon">${docIcon(d.doc_type)}</span>`}
        ${d.is_private ? html`<span class="badge badge-private" title="Only family editors can see this">Private</span>` : ''}
        ${d.ai_status === 'running' || d.ai_status === 'queued' ? html`<span class="badge badge-ai">AI reading</span>` : ''}
      </div>
      <div class="doc-meta">
        <div class="doc-title">${d.title}</div>
        <div class="muted small">${d.doc_type_label}${d.date_text ? html` · ${d.date_text}` : ''}</div>
        ${showPeople && d.people?.length ? html`<div class="muted small doc-people">${d.people.map((p) => p.name).join(', ')}</div>` : ''}
      </div>
    </a>`;
}

export function avatar(p, size = 'md') {
  const initials = (p.display_name || '?').split(' ').map((w) => w[0]).filter(Boolean).slice(0, 2).join('');
  return p.photo_url
    ? html`<img class="avatar avatar-${size}" src="${p.photo_url}" alt="">`
    : html`<span class="avatar avatar-${size} avatar-${p.sex || 'U'}">${initials}</span>`;
}

export function personChip(p) {
  return html`<a class="person-chip" href="#/person/${p.id}">${avatar(p, 'sm')}<span><strong>${p.display_name}</strong>
    ${p.life_span ? html`<span class="muted small">${p.life_span}</span>` : ''}</span></a>`;
}
