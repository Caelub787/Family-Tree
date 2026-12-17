// A calendar picker for dates on the family tree.
//
// Family history dates are often partial ("March 1923", "about 1890"), so the
// picker saves plain text like "12 March 1923", "March 1923", "1923" or
// "About 1923". Old values it can't read (like "bef. 1900") are kept as they are
// until someone picks a new date.
//
// dateField() makes the markup. One set of listeners on the page runs every
// picker, so forms only have to drop the markup in.
import { html, icon } from './ui.js';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ABOUT = /^(about|abt\.?|circa|ca\.?|c\.|around|approx\.?|approximately|est\.?|estimated|cal\.?)\s+/i;
const FIRST_YEAR = 1500;

const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();

function monthIndex(word) {
  const w = String(word || '').toLowerCase().replace(/\.$/, '');
  if (w.length < 3) return -1;
  return MONTHS.findIndex((m) => m.toLowerCase().startsWith(w.slice(0, 3)) && m.toLowerCase().startsWith(w.slice(0, Math.min(w.length, m.length))));
}

// Returns { about, year, month, day } (month and day may be null), or
// { odd: true, year } for text it can't read, or null for empty.
export function parseDate(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let s = raw;
  let about = false;
  const a = s.match(ABOUT);
  if (a) {
    about = true;
    s = s.slice(a[0].length).trim();
  }
  const ok = (day, month, year) => month >= 0 && month < 12 && year >= 1000 && (day == null || (day >= 1 && day <= daysIn(year, month)));
  const out = (day, month, year) => (ok(day, month, year) ? { about, year, month, day } : null);
  let m;
  let r = null;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) r = out(+m[3], +m[2] - 1, +m[1]);
  else if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+\.?),?\s+(\d{4})$/i))) r = out(+m[1], monthIndex(m[2]), +m[3]);
  else if ((m = s.match(/^([a-z]+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) r = out(+m[2], monthIndex(m[1]), +m[3]);
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) r = out(+m[2], +m[1] - 1, +m[3]);
  else if ((m = s.match(/^([a-z]+\.?),?\s+(\d{4})$/i))) r = out(null, monthIndex(m[1]), +m[2]);
  else if ((m = s.match(/^(\d{4})$/))) r = { about, year: +m[1], month: null, day: null };
  if (r) return r;
  const y = raw.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  return { odd: true, about: false, year: y ? +y[1] : null, month: null, day: null };
}

export function formatDate({ about, year, month, day }) {
  if (!year) return '';
  const parts = [];
  if (month != null && day) parts.push(day);
  if (month != null) parts.push(MONTHS[month]);
  parts.push(year);
  return `${about ? 'About ' : ''}${parts.join(' ')}`;
}

// The markup for one date box. Use `name` for normal forms, or `field` for
// forms that read data-field attributes instead.
export function dateField(name, value = '', { field = null, placeholder = 'Pick a date' } = {}) {
  const v = value || '';
  const input = field
    ? html`<input type="hidden" data-field="${field}" value="${v}">`
    : html`<input type="hidden" name="${name}" value="${v}">`;
  return html`<div class="datefield" data-datefield data-placeholder="${placeholder}">
    ${input}
    <button type="button" class="date-btn" aria-expanded="false">
      ${icon('calendar')}<span class="date-text ${v ? '' : 'blank'}">${v || placeholder}</span>
    </button>
    <button type="button" class="date-clear" aria-label="Clear the date" ${v ? '' : 'hidden'}>${icon('x')}</button>
  </div>`;
}

/* ---------- How the pickers behave ---------- */

const inputOf = (df) => df.querySelector('input[type=hidden]');

function setValue(df, text) {
  const input = inputOf(df);
  input.value = text;
  const label = df.querySelector('.date-text');
  label.textContent = text || df.dataset.placeholder || 'Pick a date';
  label.classList.toggle('blank', !text);
  df.querySelector('.date-clear').hidden = !text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function close(df) {
  df.querySelector('.cal')?.remove();
  df.classList.remove('open');
  df.querySelector('.date-btn')?.setAttribute('aria-expanded', 'false');
}

function closeAll(except = null) {
  document.querySelectorAll('[data-datefield].open').forEach((df) => {
    if (df !== except) close(df);
  });
}

function open(df) {
  closeAll(df);
  const parsed = parseDate(inputOf(df).value);
  const now = new Date();
  df._cal = {
    year: parsed?.year || now.getFullYear(),
    month: parsed?.month ?? (parsed?.year ? 0 : now.getMonth()),
    about: !!parsed?.about,
    picked: parsed && !parsed.odd ? parsed : null,
  };
  const panel = document.createElement('div');
  panel.className = 'cal';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Pick a date');
  df.appendChild(panel);
  df.classList.add('open');
  df.querySelector('.date-btn').setAttribute('aria-expanded', 'true');
  draw(df);
  requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

function draw(df) {
  const s = df._cal;
  const panel = df.querySelector('.cal');
  if (!panel) return;
  const now = new Date();
  const maxYear = now.getFullYear();
  if (s.year > maxYear) s.year = maxYear;
  if (s.year === maxYear && s.month > now.getMonth()) s.month = now.getMonth();
  const startDay = new Date(s.year, s.month, 1).getDay();
  const count = daysIn(s.year, s.month);
  const isFuture = (d) => s.year === maxYear && s.month === now.getMonth() && d > now.getDate();
  const isPicked = (d) => s.picked && s.picked.day === d && s.picked.month === s.month && s.picked.year === s.year;
  const isToday = (d) => s.year === maxYear && s.month === now.getMonth() && d === now.getDate();
  const atEnd = s.year === maxYear && s.month === now.getMonth();
  const atStart = s.year <= FIRST_YEAR && s.month === 0;

  const years = [];
  for (let y = maxYear; y >= FIRST_YEAR; y--) years.push(y);
  const cells = [];
  for (let i = 0; i < startDay; i++) cells.push(html`<span></span>`);
  for (let d = 1; d <= count; d++) {
    cells.push(html`<button type="button" class="cal-day ${isPicked(d) ? 'on' : ''} ${isToday(d) ? 'today' : ''}" data-day="${d}" ${isFuture(d) ? 'disabled' : ''}
      aria-label="${d} ${MONTHS[s.month]} ${s.year}">${d}</button>`);
  }
  const justMonth = s.picked && s.picked.day == null && s.picked.month === s.month && s.picked.year === s.year;
  const justYear = s.picked && s.picked.month == null && s.picked.year === s.year;

  panel.innerHTML = html`
    <div class="cal-head">
      <button type="button" class="icon-btn cal-nav" data-nav="-1" aria-label="Previous month" ${atStart ? 'disabled' : ''}>${icon('left')}</button>
      <select class="cal-month" aria-label="Month">${MONTHS.map((m, i) => html`<option value="${i}" ${i === s.month ? 'selected' : ''}>${m}</option>`)}</select>
      <select class="cal-year" aria-label="Year">${years.map((y) => html`<option value="${y}" ${y === s.year ? 'selected' : ''}>${y}</option>`)}</select>
      <button type="button" class="icon-btn cal-nav" data-nav="1" aria-label="Next month" ${atEnd ? 'disabled' : ''}>${icon('right')}</button>
    </div>
    <div class="cal-week">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => html`<span>${d}</span>`)}</div>
    <div class="cal-grid">${cells}</div>
    <div class="cal-quick">
      <span class="cal-quick-label">Only know part of it?</span>
      <button type="button" class="cal-chip ${justMonth ? 'on' : ''}" data-just="month">${MONTHS[s.month]} ${s.year}</button>
      <button type="button" class="cal-chip ${justYear ? 'on' : ''}" data-just="year">Just ${s.year}</button>
    </div>
    <label class="check cal-about"><input type="checkbox" data-about ${s.about ? 'checked' : ''}><span>It's a guess (saves as "About")</span></label>
    <div class="cal-foot">
      <button type="button" class="btn btn-small btn-ghost" data-clear>Clear</button>
      <button type="button" class="btn btn-small btn-primary" data-done>Done</button>
    </div>`.toString();
}

function pick(df, part) {
  const s = df._cal;
  s.picked = { year: s.year, month: part.month ?? null, day: part.day ?? null, about: s.about };
  setValue(df, formatDate(s.picked));
}

let installed = false;
export function installDatePickers() {
  if (installed) return;
  installed = true;

  document.addEventListener('click', (e) => {
    const df = e.target.closest('[data-datefield]');
    if (!df) {
      closeAll();
      return;
    }
    if (e.target.closest('.date-btn')) {
      if (df.classList.contains('open')) close(df);
      else open(df);
      return;
    }
    if (e.target.closest('.date-clear')) {
      setValue(df, '');
      close(df);
      return;
    }
    const s = df._cal;
    if (!s) return;
    const nav = e.target.closest('[data-nav]');
    if (nav && !nav.disabled) {
      s.month += Number(nav.dataset.nav);
      if (s.month < 0) { s.month = 11; s.year--; }
      if (s.month > 11) { s.month = 0; s.year++; }
      draw(df);
      return;
    }
    const day = e.target.closest('[data-day]');
    if (day && !day.disabled) {
      pick(df, { month: s.month, day: Number(day.dataset.day) });
      close(df);
      df.querySelector('.date-btn').focus({ preventScroll: true });
      return;
    }
    const just = e.target.closest('[data-just]');
    if (just) {
      pick(df, just.dataset.just === 'month' ? { month: s.month } : {});
      close(df);
      return;
    }
    if (e.target.closest('[data-clear]')) {
      setValue(df, '');
      close(df);
      return;
    }
    if (e.target.closest('[data-done]')) close(df);
  });

  document.addEventListener('change', (e) => {
    const df = e.target.closest('[data-datefield]');
    if (!df || !df._cal || !e.target.closest('.cal')) return;
    const s = df._cal;
    if (e.target.matches('.cal-month')) s.month = Number(e.target.value);
    else if (e.target.matches('.cal-year')) s.year = Number(e.target.value);
    else if (e.target.matches('[data-about]')) {
      s.about = e.target.checked;
      // Change the saved date right away if one is picked.
      if (s.picked) {
        s.picked.about = s.about;
        setValue(df, formatDate(s.picked));
      }
      return;
    }
    e.stopPropagation();
    draw(df);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const df = document.querySelector('[data-datefield].open');
    if (df) {
      e.stopPropagation();
      close(df);
      df.querySelector('.date-btn').focus();
    }
  }, true);
}
