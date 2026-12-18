// A calendar picker for dates on the family tree.
//
// Family history dates are often partial ("March 1923", "about 1890") or a
// range ("Between 1920 and 1925"), so the picker saves plain text like
// "12 March 1923", "March 1923", "1923", "About 1923" or "Between May 1920 and
// 1925". Old values it can't read (like "bef. 1900") are kept as they are until
// someone picks a new date.
//
// dateField() makes the markup. One set of listeners on the page runs every
// picker, so forms only have to drop the markup in.
import { html, icon } from './ui.js';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ABOUT = /^(about|abt\.?|circa|ca\.?|c\.|around|approx\.?|approximately|est\.?|estimated|cal\.?)\s+/i;
const FIRST_YEAR = 1500;
// What you know about the date: the whole day, the month, the year, or a range.
const MODES = { day: 'Exact day', month: 'Month', year: 'Year', range: 'Range' };

const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();

function monthIndex(word) {
  const w = String(word || '').toLowerCase().replace(/\.$/, '');
  if (w.length < 3) return -1;
  return MONTHS.findIndex((m) => m.toLowerCase().startsWith(w.slice(0, 3)) && m.toLowerCase().startsWith(w.slice(0, Math.min(w.length, m.length))));
}

// One date with no "about": { year, month, day } (month and day may be null).
function parseOne(s) {
  const ok = (day, month, year) => month >= 0 && month < 12 && year >= 1000 && (day == null || (day >= 1 && day <= daysIn(year, month)));
  const out = (day, month, year) => (ok(day, month, year) ? { year, month, day } : null);
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return out(+m[3], +m[2] - 1, +m[1]);
  if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+\.?),?\s+(\d{4})$/i))) return out(+m[1], monthIndex(m[2]), +m[3]);
  if ((m = s.match(/^([a-z]+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) return out(+m[2], monthIndex(m[1]), +m[3]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return out(+m[2], +m[1] - 1, +m[3]);
  if ((m = s.match(/^([a-z]+\.?),?\s+(\d{4})$/i))) return out(null, monthIndex(m[1]), +m[2]);
  if ((m = s.match(/^(\d{4})$/))) return { year: +m[1], month: null, day: null };
  return null;
}

const order = (d) => d.year * 10000 + (d.month ?? 0) * 100 + (d.day ?? 0);

// Returns { about, year, month, day } (month and day may be null),
// { range: true, from, to, year } for a range, { odd: true, year } for text it
// can't read, or null for empty.
export function parseDate(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  // "Between 1920 and 1925", "BET 1920 AND 1925", "From 1920 to 1925", "1920 to 1925", "1920-1925".
  const rm = raw.match(/^(?:between|bet\.?|from)\s+(.+?)\s+(?:and|to|-|–)\s+(.+)$/i)
    || raw.match(/^(.+?)\s*(?:\bto\b|–|\s-\s)\s*(.+)$/i)
    || raw.match(/^(\d{4})\s*-\s*(\d{4})$/);
  if (rm) {
    const a = parseOne(rm[1].trim());
    const b = parseOne(rm[2].trim());
    if (a && b) {
      const [from, to] = order(a) <= order(b) ? [a, b] : [b, a];
      return { range: true, about: false, from, to, year: from.year, month: null, day: null };
    }
  }
  let s = raw;
  let about = false;
  const a = s.match(ABOUT);
  if (a) {
    about = true;
    s = s.slice(a[0].length).trim();
  }
  const one = parseOne(s);
  if (one) return { about, ...one };
  const y = raw.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  return { odd: true, about: false, year: y ? +y[1] : null, month: null, day: null };
}

function formatOne({ year, month, day }) {
  const parts = [];
  if (month != null && day) parts.push(day);
  if (month != null) parts.push(MONTHS[month]);
  parts.push(year);
  return parts.join(' ');
}

export function formatDate(d) {
  if (!d) return '';
  if (d.range) {
    const [from, to] = order(d.from) <= order(d.to) ? [d.from, d.to] : [d.to, d.from];
    if (order(from) === order(to)) return formatOne(from);
    return `Between ${formatOne(from)} and ${formatOne(to)}`;
  }
  if (!d.year) return '';
  return `${d.about ? 'About ' : ''}${formatOne(d)}`;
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
  if (input.value === text) return;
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
  const single = parsed && !parsed.odd && !parsed.range ? parsed : null;
  const start = parsed?.range ? parsed.from : parsed;
  let mode = 'day';
  if (parsed?.range) mode = 'range';
  else if (single && single.month == null) mode = 'year';
  else if (single && single.day == null) mode = 'month';
  const baseYear = start?.year || now.getFullYear();
  df._cal = {
    mode,
    year: baseYear,
    month: start?.month ?? (start?.year ? 0 : now.getMonth()),
    about: !!parsed?.about,
    picked: single,
    // Range ends: a month is optional on each.
    from: parsed?.range ? { year: parsed.from.year, month: parsed.from.month } : { year: baseYear, month: null },
    to: parsed?.range ? { year: parsed.to.year, month: parsed.to.month } : { year: Math.min(baseYear + 5, now.getFullYear()), month: null },
    // True once someone changes the month or year, so Done can save it.
    touched: false,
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

function yearOptions(selected) {
  const maxYear = new Date().getFullYear();
  const out = [];
  for (let y = maxYear; y >= FIRST_YEAR; y--) out.push(html`<option value="${y}" ${y === selected ? 'selected' : ''}>${y}</option>`);
  return out;
}

function monthOptions(selected, { any = false } = {}) {
  return html`${any ? html`<option value="" ${selected == null ? 'selected' : ''}>Any month</option>` : ''}
    ${MONTHS.map((m, i) => html`<option value="${i}" ${i === selected ? 'selected' : ''}>${m}</option>`)}`;
}

function draw(df) {
  const s = df._cal;
  const panel = df.querySelector('.cal');
  if (!panel) return;
  const now = new Date();
  const maxYear = now.getFullYear();
  if (s.year > maxYear) s.year = maxYear;
  if (s.year === maxYear && s.month > now.getMonth()) s.month = now.getMonth();

  let body;
  if (s.mode === 'day') {
    const startDay = new Date(s.year, s.month, 1).getDay();
    const count = daysIn(s.year, s.month);
    const isFuture = (d) => s.year === maxYear && s.month === now.getMonth() && d > now.getDate();
    const isPicked = (d) => s.picked && s.picked.day === d && s.picked.month === s.month && s.picked.year === s.year;
    const isToday = (d) => s.year === maxYear && s.month === now.getMonth() && d === now.getDate();
    const atEnd = s.year === maxYear && s.month === now.getMonth();
    const atStart = s.year <= FIRST_YEAR && s.month === 0;
    const cells = [];
    for (let i = 0; i < startDay; i++) cells.push(html`<span></span>`);
    for (let d = 1; d <= count; d++) {
      cells.push(html`<button type="button" class="cal-day ${isPicked(d) ? 'on' : ''} ${isToday(d) ? 'today' : ''}" data-day="${d}" ${isFuture(d) ? 'disabled' : ''}
        aria-label="${d} ${MONTHS[s.month]} ${s.year}">${d}</button>`);
    }
    body = html`
      <div class="cal-head">
        <button type="button" class="icon-btn cal-nav" data-nav="-1" aria-label="Previous month" ${atStart ? 'disabled' : ''}>${icon('left')}</button>
        <select class="cal-month" aria-label="Month">${monthOptions(s.month)}</select>
        <select class="cal-year" aria-label="Year">${yearOptions(s.year)}</select>
        <button type="button" class="icon-btn cal-nav" data-nav="1" aria-label="Next month" ${atEnd ? 'disabled' : ''}>${icon('right')}</button>
      </div>
      <div class="cal-week">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => html`<span>${d}</span>`)}</div>
      <div class="cal-grid">${cells}</div>
      <p class="cal-tip">Don't know the day? Tap <strong>Month</strong> or <strong>Year</strong> above.</p>`;
  } else if (s.mode === 'month') {
    body = html`<div class="cal-pair">
        <label>Month<select class="cal-month" aria-label="Month">${monthOptions(s.month)}</select></label>
        <label>Year<select class="cal-year" aria-label="Year">${yearOptions(s.year)}</select></label>
      </div>`;
  } else if (s.mode === 'year') {
    body = html`<div class="cal-pair cal-single">
        <label>Year<select class="cal-year" aria-label="Year">${yearOptions(s.year)}</select></label>
      </div>`;
  } else {
    body = html`
      <div class="cal-range-row"><span class="cal-range-label">From</span><div class="cal-pair">
        <select data-end="from" data-part="month" aria-label="From month">${monthOptions(s.from.month, { any: true })}</select>
        <select data-end="from" data-part="year" aria-label="From year">${yearOptions(s.from.year)}</select></div></div>
      <div class="cal-range-row"><span class="cal-range-label">To</span><div class="cal-pair">
        <select data-end="to" data-part="month" aria-label="To month">${monthOptions(s.to.month, { any: true })}</select>
        <select data-end="to" data-part="year" aria-label="To year">${yearOptions(s.to.year)}</select></div></div>
      <p class="cal-tip">Saves as "${rangeText(s)}".</p>`;
  }

  panel.innerHTML = html`
    <div class="cal-modes" role="group" aria-label="What do you know?">
      ${Object.entries(MODES).map(([k, label]) => html`<button type="button" class="cal-mode ${s.mode === k ? 'on' : ''}" data-mode="${k}" aria-pressed="${s.mode === k ? 'true' : 'false'}">${label}</button>`)}
    </div>
    ${body}
    ${s.mode !== 'range' ? html`<label class="check cal-about"><input type="checkbox" data-about ${s.about ? 'checked' : ''}><span>It's a guess (saves as "About")</span></label>` : ''}
    <div class="cal-foot">
      <button type="button" class="btn btn-small btn-ghost" data-clear>Clear</button>
      <button type="button" class="btn btn-small btn-primary" data-done>${s.mode === 'day' ? 'Done' : 'Save'}</button>
    </div>`.toString();
}

const rangeText = (s) => formatDate({ range: true, from: { ...s.from, day: null }, to: { ...s.to, day: null } });

// Saves what the picker shows, for the modes that don't need a tap on a day.
function saveShown(df) {
  const s = df._cal;
  if (s.mode === 'month') pick(df, { month: s.month });
  else if (s.mode === 'year') pick(df, {});
  else if (s.mode === 'range') setValue(df, rangeText(s));
  // On the calendar, picking a month or year without a day still counts.
  else if (s.mode === 'day' && s.touched) pick(df, { month: s.month });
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
    const mode = e.target.closest('[data-mode]');
    if (mode) {
      s.mode = mode.dataset.mode;
      if (s.mode === 'month' && s.picked?.month == null) s.month = s.month ?? 0;
      draw(df);
      return;
    }
    const nav = e.target.closest('[data-nav]');
    if (nav && !nav.disabled) {
      s.month += Number(nav.dataset.nav);
      if (s.month < 0) { s.month = 11; s.year--; }
      if (s.month > 11) { s.month = 0; s.year++; }
      s.touched = true;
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
    if (e.target.closest('[data-clear]')) {
      setValue(df, '');
      close(df);
      return;
    }
    if (e.target.closest('[data-done]')) {
      saveShown(df);
      close(df);
      df.querySelector('.date-btn').focus({ preventScroll: true });
    }
  });

  document.addEventListener('change', (e) => {
    const df = e.target.closest('[data-datefield]');
    if (!df || !df._cal || !e.target.closest('.cal')) return;
    const s = df._cal;
    e.stopPropagation();
    if (e.target.matches('[data-about]')) {
      s.about = e.target.checked;
      // Change the saved date right away if one is picked.
      if (s.picked) {
        s.picked.about = s.about;
        setValue(df, formatDate(s.picked));
      }
      return;
    }
    if (e.target.matches('[data-end]')) {
      const end = s[e.target.dataset.end];
      const v = e.target.value;
      if (e.target.dataset.part === 'month') end.month = v === '' ? null : Number(v);
      else end.year = Number(v);
      // Saved as it changes, so closing the picker any way keeps it.
      setValue(df, rangeText(s));
      draw(df);
      return;
    }
    if (e.target.matches('.cal-month')) s.month = Number(e.target.value);
    else if (e.target.matches('.cal-year')) s.year = Number(e.target.value);
    s.touched = true;
    // Month and year boxes save as they change, so a day is never needed.
    if (s.mode === 'month' || s.mode === 'year') saveShown(df);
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
