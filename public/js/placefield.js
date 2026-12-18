// A place picker for birth places, death places and so on.
//
// Tapping the box opens a sheet with Country, State, County, City or town, and
// "More detail" for things like a hospital, farm or street. Each box has a list
// to pick from, but anything can be typed in too, for places that aren't on the
// list (small villages, old country names, "at sea").
//
// The place is saved as plain text in the usual order, smallest first:
// "Solvang, Santa Barbara County, California, United States". When the sheet
// opens again the server splits that text back into the boxes.
import { api } from './api.js';
import { html, icon, openModal, $, $$ } from './ui.js';

const LEVELS = ['country', 'region', 'county', 'city'];
const LAST_COUNTRY = 'last-place-country';

// Same folding as the server, so "krakow" finds "Kraków".
const EXTRA = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', þ: 'th', ð: 'd' };
export const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[łđøßæœıþð]/g, (c) => EXTRA[c]).replace(/[^a-z0-9]+/g, ' ').trim();
const bare = (text) => fold(text).replace(/\b(county|parish|borough|district|province|region|state|city of)\b/g, ' ').replace(/\s+/g, ' ').trim();

// What the second and third boxes are called in a few countries.
const REGION_WORD = {
  US: 'State', AU: 'State', BR: 'State', DE: 'State', IN: 'State', MX: 'State', CA: 'Province or territory',
  GB: 'England, Scotland, Wales or N. Ireland', IE: 'Province', IT: 'Region', FR: 'Region', ES: 'Region', PL: 'Province',
};
const COUNTY_WORD = { US: 'County', GB: 'County', IE: 'County', FR: 'Department', IT: 'Province', DE: 'District', PL: 'County' };

export function composePlace(p) {
  const city = (p.city || '').trim();
  const region = (p.region_name || '').trim();
  let county = (p.county_name || '').trim();
  // Skip "Paris, Paris" and the like.
  if (county && (bare(county) === bare(city) || bare(county) === bare(region))) county = '';
  const out = [p.detail, city, county, region, p.country_name].map((x) => String(x || '').trim()).filter(Boolean);
  return out.filter((x, i) => i === 0 || fold(x) !== fold(out[i - 1])).join(', ');
}

// The markup for one place box. Use `name` for normal forms, or `field` for
// forms that read data-field attributes instead.
export function placeField(name, value = '', { field = null, placeholder = 'Pick a place', title = 'Pick a place' } = {}) {
  const v = value || '';
  const input = field
    ? html`<input type="hidden" data-field="${field}" value="${v}">`
    : html`<input type="hidden" name="${name}" value="${v}">`;
  return html`<div class="datefield placefield" data-placefield data-placeholder="${placeholder}" data-title="${title}">
    ${input}
    <button type="button" class="date-btn place-btn">
      ${icon('pin')}<span class="date-text ${v ? '' : 'blank'}">${v || placeholder}</span>
    </button>
    <button type="button" class="date-clear" aria-label="Clear the place" ${v ? '' : 'hidden'}>${icon('x')}</button>
  </div>`;
}

// A labelled place box, like dateBox() in forms.js.
export function placeBox(label, name, value, opts = {}) {
  return html`<div class="field"><span class="field-label">${label}</span>${placeField(name, value, { title: label, ...opts })}</div>`;
}

function setValue(pf, text) {
  const input = pf.querySelector('input[type=hidden]');
  input.value = text;
  const label = pf.querySelector('.date-text');
  label.textContent = text || pf.dataset.placeholder || 'Pick a place';
  label.classList.toggle('blank', !text);
  pf.querySelector('.date-clear').hidden = !text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/* ---------- Lists from the server, kept for the visit ---------- */

const cache = new Map();
const loaded = new Map();
function load(url) {
  if (!cache.has(url)) {
    cache.set(url, api.get(url).then((v) => {
      loaded.set(url, v);
      return v;
    }, (err) => {
      cache.delete(url);
      throw err;
    }));
  }
  return cache.get(url);
}
const COUNTRIES_URL = '/api/places/countries';
const regionsUrl = (c) => `/api/places/regions?country=${encodeURIComponent(c)}`;
const countiesUrl = (c, r) => `/api/places/counties?country=${encodeURIComponent(c)}&region=${encodeURIComponent(r)}`;
const countries = () => load(COUNTRIES_URL);
const regions = (c) => load(regionsUrl(c)).then((r) => r.regions);
const counties = (c, r) => load(countiesUrl(c, r)).then((x) => x.counties);
const historicList = (names) => names.map((name) => ({ code: '', name, historic: true }));
const finePointer = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

function rank(list, q, getName = (x) => x.name) {
  const key = fold(q);
  if (!key) return list;
  const scored = [];
  for (const x of list) {
    const k = fold(getName(x));
    let s;
    if (k === key) s = 0;
    else if (k.startsWith(key)) s = 1;
    else if (k.includes(` ${key}`)) s = 2;
    else if (k.includes(key)) s = 3;
    else continue;
    scored.push([s, x]);
  }
  return scored.sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

/* ---------- The sheet ---------- */

function combo(level, placeholder) {
  return html`<div class="picker combo" data-combo="${level}">
    <input type="text" class="combo-input" data-level="${level}" placeholder="${placeholder}" autocomplete="off" autocapitalize="words" enterkeyhint="next">
    <button type="button" class="combo-x" aria-label="Empty this box" tabindex="-1" hidden>${icon('x')}</button>
    <div class="picker-list" hidden></div>
  </div>`;
}

function openSheet(pf) {
  const hidden = pf.querySelector('input[type=hidden]');
  const original = hidden.value.trim();
  const parts = { country: '', country_name: '', region: '', region_name: '', county: '', county_name: '', city: '', detail: '' };
  // Where the picked town is, so changing the state above it can clear it.
  let cityFrom = null;
  let touched = false;

  openModal({
    title: pf.dataset.title || 'Pick a place',
    body: html`<div class="form place-sheet">
      <p class="muted small place-help">Pick from the lists, or type it yourself if it's not there.
        Know the town? Start with <strong>City or town</strong> and the rest fills in.</p>
      <div class="field"><span class="field-label">Country</span>${combo('country', 'Like United States')}</div>
      <div class="field"><span class="field-label" data-word="region">State or province</span>${combo('region', 'Pick or type')}</div>
      <div class="field"><span class="field-label"><span data-word="county">County or district</span> <span class="hint-inline">optional</span></span>${combo('county', 'Pick or type')}</div>
      <div class="field"><span class="field-label">City or town</span>${combo('city', 'Type a town or city')}</div>
      <label>More detail <span class="hint-inline">optional</span>
        <input type="text" data-level="detail" placeholder="Hospital, farm, street, church, neighborhood..." autocomplete="off" enterkeyhint="done"></label>
      <div class="place-preview"><span>Saves as</span><strong data-preview></strong></div>
      <div class="form-actions">
        <button type="button" class="btn" data-clear>Clear</button>
        <button type="button" class="btn btn-primary" data-save>Use this place</button>
      </div>
      <p class="place-credit">Place lists from <a href="https://www.geonames.org" target="_blank" rel="noopener">GeoNames</a></p>
    </div>`,
    onMount(el, close) {
      const box = (level) => $(`input[data-level="${level}"]`, el);
      const nameKey = (level) => (level === 'city' || level === 'detail' ? level : `${level}_name`);

      const refresh = () => {
        for (const level of [...LEVELS, 'detail']) {
          const input = box(level);
          if (document.activeElement !== input) input.value = parts[nameKey(level)] || '';
          const x = input.parentElement.querySelector('.combo-x');
          if (x) x.hidden = !input.value;
        }
        $('[data-word="region"]', el).textContent = REGION_WORD[parts.country] || (parts.country ? 'State, province or region' : 'State or province');
        $('[data-word="county"]', el).textContent = COUNTY_WORD[parts.country] || 'County or district';
        const text = composePlace(parts);
        const preview = $('[data-preview]', el);
        preview.textContent = text || 'Nothing picked yet';
        preview.classList.toggle('muted', !text);
      };

      // Picking something from a list. Boxes under it that no longer fit are emptied.
      const pick = (level, item) => {
        touched = true;
        if (level === 'country') {
          if (item.code !== parts.country) {
            if (parts.region) Object.assign(parts, { region: '', region_name: '' });
            if (parts.county) Object.assign(parts, { county: '', county_name: '' });
            if (cityFrom && cityFrom.country !== item.code) {
              parts.city = '';
              cityFrom = null;
            }
          }
          parts.country = item.code || '';
          parts.country_name = item.name;
          if (item.code) localStorage.setItem(LAST_COUNTRY, item.code);
        } else if (level === 'region') {
          if (item.code !== parts.region && parts.county) Object.assign(parts, { county: '', county_name: '' });
          if (cityFrom && cityFrom.region !== item.code) {
            parts.city = '';
            cityFrom = null;
          }
          parts.region = item.code;
          parts.region_name = item.name;
        } else if (level === 'county') {
          if (cityFrom && cityFrom.county !== item.code) {
            parts.city = '';
            cityFrom = null;
          }
          parts.county = item.code;
          parts.county_name = item.name;
        } else if (level === 'city') {
          Object.assign(parts, {
            city: item.name,
            country: item.country,
            country_name: item.country_name,
            region: item.region,
            region_name: item.region_name,
            county: item.county,
            county_name: item.county_name,
          });
          cityFrom = { country: item.country, region: item.region, county: item.county };
          if (item.country) localStorage.setItem(LAST_COUNTRY, item.country);
        }
        refresh();
      };

      // Boxes under this one that came from a list no longer fit once it changes.
      const clearBelow = (level) => {
        for (const lower of LEVELS.slice(LEVELS.indexOf(level) + 1)) {
          if (lower === 'city') {
            if (cityFrom) {
              parts.city = '';
              cityFrom = null;
            }
          } else if (parts[lower]) {
            parts[lower] = '';
            parts[`${lower}_name`] = '';
          }
        }
      };
      // The list for a box as it is right now, if it has loaded.
      const listNow = (level) => {
        if (level === 'country') {
          const c = loaded.get(COUNTRIES_URL);
          return c ? [...c.countries, ...historicList(c.historic)] : [];
        }
        if (level === 'region') return parts.country ? loaded.get(regionsUrl(parts.country))?.regions || [] : [];
        if (level === 'county') return parts.country && parts.region ? loaded.get(countiesUrl(parts.country, parts.region))?.counties || [] : [];
        return [];
      };

      // What each list shows for what was typed.
      const sources = {
        async country(q) {
          const { countries: all, historic } = await countries();
          const last = localStorage.getItem(LAST_COUNTRY);
          let list = q ? rank([...all, ...historicList(historic)], q) : [...all, ...historicList(historic)];
          if (!q && last) list = [...list.filter((c) => c.code === last), ...list.filter((c) => c.code !== last)];
          return list.slice(0, q ? 40 : 400).map((c) => ({ ...c, label: c.name, sub: c.historic ? 'No longer a country' : '' }));
        },
        async region(q) {
          if (!parts.country) return null;
          return rank(await regions(parts.country), q).map((r) => ({ ...r, label: r.name }));
        },
        async county(q) {
          if (!parts.country || !parts.region) return null;
          return rank(await counties(parts.country, parts.region), q).map((r) => ({ ...r, label: r.name }));
        },
        async city(q) {
          if (!q.trim() && !(parts.country && parts.region && parts.county)) return null;
          const params = new URLSearchParams({ q: q.trim() });
          if (parts.country) params.set('country', parts.country);
          if (parts.region) params.set('region', parts.region);
          if (parts.county) params.set('county', parts.county);
          const { towns } = await api.get(`/api/places/towns?${params}`);
          return towns.map((t) => ({
            ...t,
            label: t.name,
            sub: [t.county_name, t.region_name, parts.country ? '' : t.country_name].filter(Boolean).join(', '),
          }));
        },
      };
      const emptyText = {
        country: 'Not on the list. That\'s fine, what you typed will be used.',
        region: 'Not on the list. That\'s fine, what you typed will be used.',
        county: 'Not on the list. That\'s fine, what you typed will be used.',
        city: 'Not on the list. That\'s fine, small places often aren\'t. What you typed will be used.',
      };
      const noList = {
        region: 'Pick a country from the list to see its states, or just type it.',
        county: 'Pick a state from the list to see its counties, or just type it.',
        city: 'Start typing a town or city.',
      };

      for (const level of LEVELS) {
        const wrap = $(`[data-combo="${level}"]`, el);
        const input = box(level);
        const list = $('.picker-list', wrap);
        let items = [];
        let active = -1;
        let seq = 0;
        let timer = null;
        // What the box said when it was tapped, to tell if it was changed.
        let before = '';
        const x = $('.combo-x', wrap);

        const draw = () => {
          $$('.picker-item', list).forEach((b, i) => b.classList.toggle('active', i === active));
        };
        const show = async () => {
          const mine = ++seq;
          let found;
          try {
            found = await sources[level](input.value);
          } catch {
            found = [];
          }
          if (mine !== seq || document.activeElement !== input) return;
          items = found || [];
          active = -1;
          if (found === null) {
            list.innerHTML = html`<div class="picker-empty">${noList[level]}</div>`.toString();
          } else if (!items.length) {
            list.innerHTML = html`<div class="picker-empty">${input.value.trim() ? emptyText[level] : 'Nothing to pick here yet.'}</div>`.toString();
          } else {
            list.innerHTML = items.slice(0, 400).map((it, i) => html`<button type="button" class="picker-item" data-i="${i}">
              <span class="row-text"><span class="row-title">${it.label}</span>${it.sub ? html`<span class="row-sub">${it.sub}</span>` : ''}</span>
            </button>`).join('');
          }
          list.hidden = false;
          list.scrollTop = 0;
        };
        const hide = () => {
          seq++;
          list.hidden = true;
        };
        const choose = (i) => {
          const it = items[i];
          if (!it) return;
          pick(level, it);
          input.value = it.label;
          before = it.label;
          x.hidden = false;
          hide();
          // Go on to the next box down.
          const next = { country: 'region', region: 'city', county: 'city', city: 'detail' }[level];
          if (next) setTimeout(() => box(next)?.focus({ preventScroll: false }), 0);
        };

        list.addEventListener('mousedown', (e) => e.preventDefault());
        list.addEventListener('click', (e) => {
          const b = e.target.closest('[data-i]');
          if (b) choose(Number(b.dataset.i));
        });
        input.addEventListener('focus', () => {
          before = input.value;
          // On a computer, typing replaces what's there. Phones keep the text so it can be fixed.
          if (finePointer()) input.select();
          show();
        });
        input.addEventListener('input', () => {
          touched = true;
          parts[nameKey(level)] = input.value.trim();
          if (level === 'city') cityFrom = null;
          x.hidden = !input.value;
          refresh();
          clearTimeout(timer);
          timer = setTimeout(show, level === 'city' ? 180 : 60);
        });
        input.addEventListener('blur', () => {
          setTimeout(hide, 150);
          const text = input.value.trim();
          if (level === 'city' || fold(text) === fold(before)) return;
          before = text;
          // Typed a name that is on the list ("california"): same as picking it.
          const exact = text && listNow(level).find((it) => fold(it.name) === fold(text));
          if (exact) {
            pick(level, exact);
            return;
          }
          // Typed by hand: keep the words, and empty the boxes under it that came from a list.
          parts[level] = '';
          clearBelow(level);
          refresh();
        });
        x.addEventListener('mousedown', (e) => e.preventDefault());
        x.addEventListener('click', () => {
          touched = true;
          input.value = '';
          before = '';
          parts[nameKey(level)] = '';
          if (level === 'city') cityFrom = null;
          else parts[level] = '';
          clearBelow(level);
          refresh();
          input.focus();
          show();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (list.hidden || !items.length) return;
            e.preventDefault();
            active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            draw();
            $$('.picker-item', list)[active]?.scrollIntoView({ block: 'nearest' });
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (!list.hidden && items.length && (active >= 0 || fold(items[0].label).startsWith(fold(input.value)))) choose(Math.max(active, 0));
            else {
              hide();
              const next = { country: 'region', region: 'county', county: 'city', city: 'detail' }[level];
              box(next)?.focus();
            }
          } else if (e.key === 'Escape' && !list.hidden) {
            e.preventDefault();
            e.stopPropagation();
            hide();
          }
        });
      }

      const detail = box('detail');
      detail.addEventListener('input', () => {
        touched = true;
        parts.detail = detail.value.trim();
        refresh();
      });

      const save = () => {
        // Opened and closed without changing anything: keep the text exactly as it was.
        if (touched) setValue(pf, composePlace(parts));
        close();
        pf.querySelector('.place-btn')?.focus({ preventScroll: true });
      };
      detail.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          save();
        }
      });
      $('[data-save]', el).onclick = save;
      $('[data-clear]', el).onclick = () => {
        setValue(pf, '');
        close();
      };

      refresh();
      if (finePointer()) setTimeout(() => box('city').focus(), 60);
      if (original) {
        $('[data-preview]', el).textContent = original;
        api.get(`/api/places/parse?text=${encodeURIComponent(original)}`).then(({ parts: found }) => {
          if (touched) return;
          Object.assign(parts, found);
          if (found.city && found.region) cityFrom = { country: found.country, region: found.region, county: found.county };
          refresh();
          // Show the saved text as it is, even if the boxes would put it a little differently.
          $('[data-preview]', el).textContent = original;
        }).catch(() => {
          parts.city = original;
          refresh();
        });
      }
    },
  });
}

let installed = false;
export function installPlacePickers() {
  if (installed) return;
  installed = true;
  document.addEventListener('click', (e) => {
    const pf = e.target.closest('[data-placefield]');
    if (!pf) return;
    if (e.target.closest('.place-btn')) openSheet(pf);
    else if (e.target.closest('.date-clear')) setValue(pf, '');
  });
}
