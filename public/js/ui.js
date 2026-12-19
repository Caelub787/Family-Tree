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

import { reduceMotion } from './motion.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------- Icons ---------- */

const ICONS = {
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><path d="M12 14.5v2"/>',
  message: '<path d="M20 12a8 8 0 0 1-11.8 7L4 20.5l1.4-4.2A8 8 0 1 1 20 12z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/>',
  phone: '<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  tree: '<circle cx="12" cy="5" r="2.6"/><circle cx="5.5" cy="19" r="2.6"/><circle cx="18.5" cy="19" r="2.6"/><path d="M12 7.6V12M5.5 16.4V13a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v3.4"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2 .8 3.5 2.8 3.5 5.7"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/>',
  sparkle: '<path d="M11 3.5l1.8 4.9 4.9 1.8-4.9 1.8L11 16.9l-1.8-4.9-4.9-1.8 4.9-1.8z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  userPlus: '<circle cx="10" cy="8" r="4"/><path d="M2.5 21c0-4 3.4-7 7.5-7 1.5 0 2.9.4 4 1.1M19 14v6M16 17h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  home: '<path d="M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
  photo: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
  note: '<path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M15 20v-4a1 1 0 0 1 1-1h4M8 9h8M8 13h5"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5M12 17.2v.1"/>',
  stack: '<rect x="4" y="8" width="13" height="12" rx="2"/><path d="M8 5h10a2 2 0 0 1 2 2v10"/>',
  pin: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  map: '<path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6z"/><path d="M9 4v14M15 6v14"/>',
  cake: '<path d="M4 20h16M5 20v-6.5a1.5 1.5 0 0 1 1.5-1.5h11a1.5 1.5 0 0 1 1.5 1.5V20"/><path d="M5 15.5c1.2 0 1.2 1 2.3 1s1.2-1 2.3-1 1.2 1 2.4 1 1.2-1 2.3-1 1.2 1 2.4 1 1.1-1 2.3-1M12 12V9M12 6.5c-.8-.8-.8-1.8 0-3 .8 1.2.8 2.2 0 3z"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7.3 4.2 4.2 0 0 1 19.5 10C19.5 15.4 12 20 12 20z"/>',
};

export function icon(name, cls = '') {
  return raw(`<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`);
}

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

export function cap(s) {
  const t = String(s || '');
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

// "grandmother" becomes "Your grandmother".
export function yourRel(rel) {
  if (!rel) return '';
  if (rel === 'you') return 'This is you';
  return `Your ${rel}`;
}

// Dates saved by the server, like "2026-12-03 14:05:00" (UTC) or an ISO string.
export function shortDate(value) {
  if (!value) return '';
  let s = String(value);
  if (/^\d{4}-\d\d-\d\d \d/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// "5 minutes ago", "yesterday", or a date for anything older than a week.
export function timeAgo(value) {
  if (!value) return '';
  let s = String(value);
  if (/^\d{4}-\d\d-\d\d \d/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const secs = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return mins === 1 ? 'a minute ago' : `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// What to say after asking the AI to read everything it has not read yet.
export function readAllMessage({ queued = 0, remembered = 0 } = {}) {
  const parts = [];
  if (queued) parts.push(`The AI is reading ${plural(queued, 'item')} in the background. Check back in a few minutes.`);
  if (remembered) parts.push(`${plural(remembered, 'item was', 'items were')} already in its memory, so ${remembered === 1 ? 'it was' : 'they were'} filled in for free.`);
  return parts.join(' ') || 'There was nothing new for the AI to read.';
}

export function money(n) {
  const v = Number(n || 0);
  return v < 1 && v > 0 ? `$${v.toFixed(2)}` : `$${v.toFixed(2).replace(/\.00$/, '')}`;
}

// A link that opens the address in the phone's map app: Apple Maps on an
// iPhone or iPad, Google Maps everywhere else.
export function mapUrl(where) {
  const q = encodeURIComponent(where);
  const ua = navigator.userAgent;
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return apple ? `https://maps.apple.com/?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`;
}

export function isPhone() {
  return window.matchMedia('(max-width: 959px)').matches;
}

/* ---------- Toasts ---------- */

export function toast(message, kind = 'info', ms = 4000) {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  // Keep it to two at a time so they don't pile up over the page.
  while (root.children.length >= 2) root.firstElementChild.remove();
  root.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
  setTimeout(() => {
    el.classList.remove('show');
    el.classList.add('hide');
    setTimeout(() => el.remove(), 320);
  }, ms);
}

export function showError(err) {
  toast(err?.message || String(err), 'error', 6000);
}

/* ---------- Modals and sheets ---------- */

// On phones these slide up from the bottom. On bigger screens they sit in the middle.
// Open popups, newest last. Each one also gets a browser history entry, so the
// phone's back button or swipe closes the popup instead of leaving the page.
const modalStack = [];
let modalSeq = 0;
let stepping = false;

// If we're sitting on a history entry for a popup that is already closed, go back
// over it, so the back button never seems to do nothing.
function stepOverStale() {
  if (stepping) return;
  const at = history.state?.modalId;
  if (at && !modalStack.some((m) => m.id === at)) {
    stepping = true;
    history.back();
  }
}

window.addEventListener('popstate', (e) => {
  if (stepping) {
    stepping = false;
    stepOverStale();
    return;
  }
  const at = e.state?.modalId || 0;
  // Back was pressed: close every popup newer than the entry we landed on.
  for (const m of [...modalStack].reverse()) if (m.id > at) m.close({ fromHistory: true });
  stepOverStale();
});
setTimeout(stepOverStale, 0);

export function openModal({ title, body, wide = false, onMount, onClose }) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  setHTML(wrap, html`
    <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="modal-head">
        <h2>${title}</h2>
        <button class="icon-btn" data-close aria-label="Close">${icon('x')}</button>
      </div>
      <div class="modal-body">${body}</div>
    </div>`);
  root.appendChild(wrap);
  document.body.style.overflow = 'hidden';
  // Ids keep growing even across page reloads, so old history entries are always older.
  modalSeq = Math.max(modalSeq + 1, Date.now());
  const id = modalSeq;
  history.pushState({ modalId: id }, '');
  let closed = false;
  let dirty = false;
  const entry = { id, wrap };
  modalStack.push(entry);
  const close = ({ fromHistory = false, instant = false } = {}) => {
    if (closed) return;
    closed = true;
    const i = modalStack.indexOf(entry);
    if (i >= 0) modalStack.splice(i, 1);
    // Slide away first, then go. It can't be clicked while it leaves.
    if (instant || reduceMotion()) wrap.remove();
    else {
      wrap.classList.add('closing');
      wrap.inert = true;
      setTimeout(() => wrap.remove(), 240);
    }
    if (!modalStack.length) document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
    // Take our history entry back off, unless the page has already moved on.
    if (!fromHistory) setTimeout(stepOverStale, 0);
    onClose?.();
  };
  entry.close = close;
  // A tap outside or Escape closes it, but asks first if something was typed in.
  const softClose = async () => {
    if (!dirty) return close();
    const ok = await confirmDialog('What you typed here has not been saved yet.', {
      title: 'Close without saving?', okText: 'Close it', danger: true,
    });
    if (ok) close();
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || modalStack[modalStack.length - 1] !== entry) return;
    if (e.defaultPrevented) return;
    softClose();
  };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) softClose();
  });
  $('[data-close]', wrap).addEventListener('click', () => close());
  const modal = $('.modal', wrap);
  modal.addEventListener('input', (e) => {
    if (e.target.matches('input:not([type=file]):not(.picker-input), textarea')) dirty = true;
  });
  onMount?.(modal, close);
  // Only jump into the first box on computers. On phones it would pop the keyboard up over the form.
  // Never into a name search box, since that opens its list over the rest of the popup.
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    setTimeout(() => {
      const first = [...modal.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select')]
        .find((el) => !el.closest('.picker') && el.offsetParent !== null);
      first?.focus();
    }, 30);
  }
  return { el: modal, close };
}

export function closeAllModals() {
  // Called when the page changes. The history entries are skipped over later by the popstate handler.
  for (const m of [...modalStack]) m.close({ fromHistory: true, instant: true });
  document.getElementById('modal-root').innerHTML = '';
  document.body.style.overflow = '';
}

export function confirmDialog(message, { okText = 'Yes, go ahead', danger = false, title = 'Are you sure?' } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    openModal({
      title,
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

// A list of big buttons, like the menu behind the + button.
// actions: [{ icon, title, sub, href, onClick, clay }]
export function actionSheet(title, actions) {
  openModal({
    title,
    body: html`<div class="sheet-actions">${actions.map((a, i) => html`
      ${a.href ? raw(`<a class="sheet-action" href="${esc(a.href)}" data-i="${i}">`) : raw(`<button type="button" class="sheet-action" data-i="${i}">`)}
        <span class="ico ${a.clay ? 'clay' : ''}">${icon(a.icon)}</span>
        <span><strong>${a.title}</strong>${a.sub ? html`<span class="muted small">${a.sub}</span>` : ''}</span>
      ${raw(a.href ? '</a>' : '</button>')}`)}</div>`,
    onMount(el, close) {
      $$('[data-i]', el).forEach((b) => {
        b.addEventListener('click', () => {
          const a = actions[Number(b.dataset.i)];
          close();
          a.onClick?.();
        });
      });
    },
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
    button.dataset.label = button.innerHTML;
    button.textContent = text;
    button.disabled = true;
  } else {
    if (button.dataset.label) button.innerHTML = button.dataset.label;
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

const foldText = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s) => foldText(s).split(/[\s,()·."'-]+/).filter(Boolean);

// How well a typed search fits someone. 2: every word starts one of their
// names (or the text is in their name as typed). 1: some words do, like the
// right first name with a different last name (married or maiden). 0: no.
export function nameMatch(p, query) {
  const q = foldText(query).trim();
  if (!q) return 2;
  const hay = `${p.full_name || ''} ${p.display_name || ''} ${p.maiden_name || ''} ${p.aka || ''}`;
  if (foldText(hay).includes(q)) return 2;
  const mine = words(hay);
  const typed = words(q);
  const hits = typed.filter((w) => mine.some((m) => m.startsWith(w))).length;
  if (hits === typed.length) return 2;
  return hits && typed.length > 1 ? 1 : 0;
}

// A search box for choosing a person from the tree.
// Returns { getIds(), clear(), set(id) }. With multiple: true, chosen people show as chips.
export function personPicker(container, {
  multiple = false, exclude = [], placeholder = 'Type a name...', onPick, initial = [], filter = null, emptyText = '',
  note = null,
} = {}) {
  setHTML(container, html`
    <div class="picker">
      <input type="text" class="picker-input" placeholder="${placeholder}" autocomplete="off" enterkeyhint="search">
      <div class="picker-list" hidden></div>
      <div class="picker-chips"></div>
    </div>`);
  const input = $('.picker-input', container);
  const list = $('.picker-list', container);
  const chips = $('.picker-chips', container);
  let chosen = [...initial];
  let people = [];
  getPeopleList().then((p) => {
    people = filter ? p.filter(filter) : p;
    drawChips();
    if (!multiple && chosen.length) input.value = people.find((x) => x.id === chosen[0])?.full_name || '';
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
    const q = input.value.trim();
    // Best matches first, then close ones (right first name, other last name).
    const scored = people
      .filter((p) => !exclude.includes(p.id) && !chosen.includes(p.id))
      .map((p) => ({ p, s: nameMatch(p, q) }))
      .filter((x) => x.s > 0);
    const matches = [...scored.filter((x) => x.s === 2), ...scored.filter((x) => x.s === 1)].map((x) => x.p).slice(0, 30);
    if (!matches.length) {
      setHTML(list, html`<div class="picker-empty">${people.length ? 'No one matches that name.' : (emptyText || 'No people in the tree yet.')}</div>`);
    } else {
      setHTML(list, matches.map((p) => html`<button type="button" class="picker-item" data-id="${p.id}">
        ${avatar(p, 'xs')}
        <span class="row-text"><span class="row-title">${p.full_name}</span>
          <span class="row-sub">${[p.relationship && p.relationship !== 'you' ? `Your ${p.relationship}` : '', p.life_span, note?.(p)].filter(Boolean).join(' · ')}</span></span>
      </button>`));
    }
    list.hidden = false;
    $$('.picker-item', list).forEach((b) => {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => {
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
          input.blur();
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
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 200));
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

/* ---------- Documents ---------- */

const TYPE_ICON = {
  photo: '🖼️', letter: '✉️', newspaper: '📰', certificate: '📜', record: '📋', military: '🎖️',
  immigration: '🚢', church: '⛪', book: '📖', card: '💌', audio: '🎙️', other: '📄',
};

export function docIcon(type) {
  return TYPE_ICON[type] || '📄';
}

export function docCard(d, { showPeople = true } = {}) {
  const sub = showPeople && d.people?.length ? d.people.map((p) => p.name).join(', ') : [d.doc_type_label, d.date_text].filter(Boolean).join(' · ');
  return html`
    <a class="doc-card" href="#/document/${d.id}">
      <div class="doc-thumb">
        ${d.thumb_url ? html`<img src="${d.thumb_url}" alt="" loading="lazy">` : html`<span class="doc-icon">${docIcon(d.doc_type)}</span>`}
        ${d.is_private ? html`<span class="badge badge-private" title="Only signed in family can see this">Private</span>` : ''}
        ${d.ai_status === 'running' || d.ai_status === 'queued' ? html`<span class="badge badge-ai">AI reading</span>` : ''}
        ${d.needs_names ? html`<span class="badge badge-who" title="Not everyone in this has a name yet">? Who</span>` : ''}
      </div>
      <div class="doc-meta">
        <div class="doc-title">${d.title}</div>
        <div class="doc-sub">${sub}</div>
      </div>
    </a>`;
}

/* ---------- People ---------- */

function initialsOf(name) {
  return String(name || '?').split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
}

export function tint(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) % 9973;
  return `avatar-c${h % 6}`;
}

export function avatar(p, size = 'md') {
  const name = p.display_name || p.name || '';
  return p.photo_url
    ? html`<img class="avatar avatar-${size}" src="${p.photo_url}" alt="">`
    : html`<span class="avatar avatar-${size} ${tint(name)}">${initialsOf(name)}</span>`;
}

// One tappable line for a person: photo, name, and a second line.
export function personRow(p, { sub, end, href = `#/person/${p.id}`, tag = 'a', attrs = '' } = {}) {
  const second = sub ?? [p.life_span, p.birth_place].filter(Boolean).join(' · ');
  const rel = p.relationship && p.relationship !== 'you' ? html`<span class="pill">${p.relationship}</span>` : '';
  const me = p.is_me || p.relationship === 'you' ? html`<span class="pill pill-you">You</span>` : '';
  const open = tag === 'a' ? raw(`<a class="row ${p.is_me ? 'is-me' : ''}" href="${esc(href)}" ${attrs}>`) : raw(`<button type="button" class="row" ${attrs}>`);
  return html`${open}
    ${avatar(p, 'sm')}
    <span class="row-text"><span class="row-title">${p.full_name || p.display_name}</span>${second ? html`<span class="row-sub">${second}</span>` : ''}${rel && !end ? html`<span class="row-rel">${rel}</span>` : ''}</span>
    <span class="row-end">${end ?? html`${me}${icon('right')}`}</span>
  ${raw(tag === 'a' ? '</a>' : '</button>')}`;
}
