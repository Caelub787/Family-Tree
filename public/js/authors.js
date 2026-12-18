// "Show who edited what": small notes saying who last changed each part of a
// person's page or a paper, and who wrote each part of the longer texts.
// Off unless someone turns it on. The choice is remembered on this device.
import { api } from './api.js';
import { isFamily } from './app.js';
import {
  html, $, icon, timeAgo, renderRichText,
} from './ui.js';

const KEY = 'show-authors';
const BEFORE = 'Before edits were kept';

export const authorsOn = () => isFamily() && localStorage.getItem(KEY) === '1';

// kind: 'people' or 'documents'
export function loadAuthors(kind, id) {
  if (!authorsOn()) return Promise.resolve(null);
  return api.get(`/api/${kind}/${id}/authors`).catch(() => null);
}

export function authorToggle() {
  if (!isFamily()) return '';
  return html`<label class="author-toggle" data-live-ignore>
    <input type="checkbox" id="author-toggle" ${authorsOn() ? 'checked' : ''}>
    <span class="switch" aria-hidden="true"></span>
    <span>Show who edited what</span>
  </label>`;
}

export function wireAuthorToggle(onChange) {
  const box = $('#author-toggle');
  if (!box) return;
  box.onchange = () => {
    localStorage.setItem(KEY, box.checked ? '1' : '0');
    onChange();
  };
}

// The same person always gets the same color, on every page.
function colorOf(who) {
  if (!who || who === BEFORE) return 'by-0';
  let h = 0;
  for (const ch of who) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `by-${(h % 6) + 1}`;
}

const when = (at) => (at ? ` · ${timeAgo(at)}` : '');

// "Born · Mary · 2 days ago"
export function byNote(info, label = '') {
  if (!info) return '';
  return html`<span class="by ${colorOf(info.who)}">${icon('edit')}${label ? html`<span class="by-label">${label}</span>` : ''}${info.who}${when(info.at)}</span>`;
}

// A row of notes for short fields that sit together, like a title and a date.
export function byRow(fields, list) {
  const notes = list.filter(([key]) => fields?.[key]).map(([key, label]) => byNote(fields[key], label));
  return notes.length ? html`<div class="by-row">${notes}</div>` : '';
}

// A long text split into the parts each person wrote.
export function blameHtml(blocks, { rich = false } = {}) {
  return html`<div class="blame">${blocks.map((b) => html`<div class="blame-block ${colorOf(b.who)}">
    <div class="blame-by">${b.who}${when(b.at)}</div>
    ${rich ? html`<div class="prose">${renderRichText(b.text)}</div>` : html`<div class="blame-text">${b.text}</div>`}
  </div>`)}</div>`;
}
