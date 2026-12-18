// Place names for the place picker: countries, states or provinces, counties and
// towns. The list comes from GeoNames (geonames.org, CC BY 4.0) through the
// cities.json package: every town with about 1,000 people or more, plus smaller
// county seats. Anything not on the list can still be typed in by hand.
//
// It's loaded the first time someone opens a place picker (about a quarter of a
// second) and kept in memory after that.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Countries that no longer exist but show up all the time in old records.
export const HISTORIC = [
  'Austria-Hungary', 'Austrian Empire', 'Bohemia', 'Czechoslovakia', 'East Germany', 'German Empire',
  'Kingdom of Hungary', 'Ottoman Empire', 'Prussia', 'Russian Empire', 'Soviet Union', 'West Germany', 'Yugoslavia',
];

// Other ways people write country names.
const COUNTRY_ALIASES = {
  usa: 'US', 'u s a': 'US', us: 'US', 'u s': 'US', 'united states of america': 'US', america: 'US',
  uk: 'GB', 'u k': 'GB', 'great britain': 'GB', britain: 'GB', 'united kingdom of great britain and northern ireland': 'GB',
  holland: 'NL', 'the netherlands': 'NL', 'czech republic': 'CZ', burma: 'MM', 'ivory coast': 'CI',
  russia: 'RU', 'south korea': 'KR', 'north korea': 'KP', vietnam: 'VN', 'republic of ireland': 'IE', eire: 'IE',
};
// Parts of the UK that people often write as the country.
const UK_PARTS = { england: 'ENG', scotland: 'SCT', wales: 'WLS', 'northern ireland': 'NIR' };

// Lower case, no accents, no punctuation, so "Kraków" matches "krakow".
const EXTRA = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', þ: 'th', ð: 'd' };
export function fold(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[łđøßæœıþð]/g, (c) => EXTRA[c]).replace(/[^a-z0-9]+/g, ' ').trim();
}
// "Santa Barbara County" and "Santa Barbara" are the same county.
const DIVISION_WORDS = /\b(county|parish|borough|district|province|region|state|voivodeship|oblast|department|municipality|city of)\b/g;
const bare = (text) => fold(text).replace(DIVISION_WORDS, ' ').replace(/\s+/g, ' ').trim();

let data = null;

function load() {
  if (data) return data;
  const dir = path.dirname(require.resolve('cities.json'));
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const countries = new Map();
  const country = (code) => {
    let c = countries.get(code);
    if (!c) {
      let name = code;
      try {
        name = names.of(code) || code;
      } catch {
        // Keep the code if the name is unknown.
      }
      c = { code, name, key: fold(name), regions: new Map(), counties: new Map(), towns: [] };
      countries.set(code, c);
    }
    return c;
  };
  for (const r of read('admin1.json')) {
    const [c, a] = r.code.split('.');
    country(c).regions.set(a, r.name);
  }
  for (const r of read('admin2.json')) {
    const [c, a, b] = r.code.split('.');
    country(c).counties.set(`${a}.${b}`, r.name);
  }
  const seen = new Set();
  for (const t of read('cities.json')) {
    const id = `${t.country}|${t.admin1}|${t.admin2}|${t.name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    country(t.country).towns.push({ name: t.name, key: fold(t.name), region: t.admin1 || '', county: t.admin2 || '' });
  }
  for (const c of countries.values()) c.towns.sort((a, b) => a.name.localeCompare(b.name));
  data = { countries };
  return data;
}

// Warm up in the background a little after the server starts, so the first
// person to open a place picker doesn't wait.
export function warmUp() {
  setTimeout(() => {
    try {
      load();
    } catch (err) {
      console.error('Could not load the place list:', err.message);
    }
  }, 4000).unref?.();
}

const byName = (a, b) => a.name.localeCompare(b.name);

export function listCountries() {
  const { countries } = load();
  return {
    countries: [...countries.values()].map((c) => ({ code: c.code, name: c.name })).sort(byName),
    historic: HISTORIC,
  };
}

export function listRegions(code) {
  const c = load().countries.get(String(code || '').toUpperCase());
  if (!c) return [];
  return [...c.regions].map(([k, name]) => ({ code: k, name })).sort(byName);
}

export function listCounties(code, region) {
  const c = load().countries.get(String(code || '').toUpperCase());
  if (!c || !region) return [];
  const out = [];
  for (const [k, name] of c.counties) {
    const [a, b] = k.split('.');
    if (a === region) out.push({ code: b, name });
  }
  return out.sort(byName);
}

function townOut(c, t) {
  return {
    name: t.name,
    country: c.code,
    country_name: c.name,
    region: t.region,
    region_name: c.regions.get(t.region) || '',
    county: t.county,
    county_name: c.counties.get(`${t.region}.${t.county}`) || '',
  };
}

// Towns that match what was typed, inside the country, state and county if
// those are picked. Whole name matches first, then names that start with it,
// then a word that starts with it, then anywhere in the name.
export function searchTowns({ q = '', country = '', region = '', county = '', limit = 40 } = {}) {
  const { countries } = load();
  const key = fold(q);
  const list = country ? [countries.get(String(country).toUpperCase())].filter(Boolean) : [...countries.values()];
  if (!key && !(country && region && county)) return [];
  if (!country && key.length < 2) return [];
  const ranked = [];
  for (const c of list) {
    for (const t of c.towns) {
      if (region && t.region !== region) continue;
      if (county && t.county !== county) continue;
      let rank;
      if (!key) rank = 3;
      else if (t.key === key) rank = 0;
      else if (t.key.startsWith(key)) rank = 1;
      else if (t.key.includes(` ${key}`)) rank = 2;
      else if (key.length >= 3 && t.key.includes(key)) rank = 3;
      else continue;
      ranked.push([rank, c, t]);
    }
  }
  // Without a country, places in the US come first in a tie (most of this
  // family's records are there), then the rest by name.
  ranked.sort((a, b) => a[0] - b[0] || (a[1].code === 'US' ? 0 : 1) - (b[1].code === 'US' ? 0 : 1) || a[2].name.localeCompare(b[2].name));
  return ranked.slice(0, Math.min(Number(limit) || 40, key ? 60 : 300)).map(([, c, t]) => townOut(c, t));
}

function findCountry(piece) {
  const { countries } = load();
  const key = fold(piece);
  if (!key) return null;
  const code = COUNTRY_ALIASES[key];
  if (code && countries.has(code)) return { country: countries.get(code) };
  if (UK_PARTS[key]) return { country: countries.get('GB'), region: UK_PARTS[key] };
  for (const c of countries.values()) if (c.key === key) return { country: c };
  const old = HISTORIC.find((h) => fold(h) === key);
  if (old) return { historic: old };
  return null;
}

function findRegion(c, piece) {
  const key = fold(piece);
  if (!key) return null;
  // Two letter state codes, like "CA".
  if (c.code === 'US' && /^[a-z]{2}$/.test(key) && c.regions.has(key.toUpperCase())) return key.toUpperCase();
  for (const [k, name] of c.regions) if (fold(name) === key) return k;
  const b = bare(piece);
  if (b) for (const [k, name] of c.regions) if (bare(name) === b) return k;
  return null;
}

function findCounty(c, region, piece) {
  const b = bare(piece);
  if (!b || !region) return null;
  for (const [k, name] of c.counties) {
    const [a, code] = k.split('.');
    if (a === region && bare(name) === b) return code;
  }
  return null;
}

// Turn saved text like "Solvang, Santa Barbara County, California, United States"
// back into its parts, so the picker opens with the boxes filled in. Text it
// can't place is kept: the first unknown pieces become "More detail".
export function parsePlace(text) {
  const { countries } = load();
  const pieces = String(text || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
  const parts = { country: '', country_name: '', region: '', region_name: '', county: '', county_name: '', city: '', detail: '' };
  if (!pieces.length) return parts;
  let i = pieces.length - 1;
  let c = null;
  let found = findCountry(pieces[i]);
  // "Atlanta, Georgia" means the US state, not the country.
  const us = countries.get('US');
  if (found?.country && i >= 1 && us && found.country.code !== 'US') {
    const r = findRegion(us, pieces[i]);
    const key = fold(pieces[i - 1]);
    if (r && fold(us.regions.get(r)) === fold(pieces[i]) && !found.country.towns.some((t) => t.key === key)
      && us.towns.some((t) => t.region === r && t.key === key)) found = null;
  }
  if (found?.historic) {
    parts.country_name = found.historic;
    i--;
    // No lists for old countries, so "Town, Province, Prussia" is read by position.
    if (i >= 1) {
      parts.region_name = pieces[i];
      i--;
    }
  } else if (found) {
    c = found.country;
    parts.country = c.code;
    parts.country_name = c.name;
    if (found.region) {
      parts.region = found.region;
      parts.region_name = c.regions.get(found.region) || '';
    }
    i--;
  }
  // No country written, but the last piece may be a state ("Solvang, California").
  if (!found && i >= 1) {
    const order = [countries.get('US'), ...[...countries.values()].filter((x) => x.code !== 'US')].filter(Boolean);
    for (const x of order) {
      const r = findRegion(x, pieces[i]);
      if (r && (x.code === 'US' || fold(x.regions.get(r)) === fold(pieces[i]))) {
        c = x;
        parts.country = x.code;
        parts.country_name = x.name;
        parts.region = r;
        parts.region_name = x.regions.get(r);
        i--;
        break;
      }
    }
  }
  if (c && !parts.region && i >= 0) {
    const r = findRegion(c, pieces[i]);
    if (r) {
      parts.region = r;
      parts.region_name = c.regions.get(r);
      i--;
    }
  }
  if (c && parts.region && i >= 0) {
    const k = findCounty(c, parts.region, pieces[i]);
    // A county with the same name as the town ("Paris, Paris") only counts
    // when there's a town before it.
    if (k && (i >= 1 || !c.towns.some((t) => t.region === parts.region && t.key === fold(pieces[i])))) {
      parts.county = k;
      parts.county_name = c.counties.get(`${parts.region}.${k}`);
      i--;
    }
  }
  // A county that isn't on the list ("Leeds, Yorkshire, England"): if the
  // piece before it is a town, this piece is the county.
  if (c && parts.region && !parts.county && i >= 1) {
    const isTown = (piece) => c.towns.some((t) => t.region === parts.region && t.key === fold(piece));
    if (!isTown(pieces[i]) && isTown(pieces[i - 1])) {
      parts.county_name = pieces[i];
      i--;
    }
  }
  if (i >= 0) {
    const key = fold(pieces[i]);
    const towns = c ? c.towns.filter((t) => t.key === key && (!parts.region || t.region === parts.region) && (!parts.county || t.county === parts.county)) : [];
    if (towns.length) {
      parts.city = towns[0].name;
      // Fill in the state when every town by that name is in the same one.
      if (!parts.county && towns.every((t) => t.county === towns[0].county && t.region === towns[0].region)) {
        if (!parts.region) {
          parts.region = towns[0].region;
          parts.region_name = c.regions.get(towns[0].region) || '';
        }
      }
    } else {
      parts.city = pieces[i];
    }
    i--;
  }
  if (i >= 0) parts.detail = pieces.slice(0, i + 1).join(', ');
  return parts;
}
