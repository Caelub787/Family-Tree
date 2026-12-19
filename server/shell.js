// The app's own page (index.html) and its service worker, filled in when the
// server starts:
//   - a build id made from every file the page uses, so phones know when
//     there is a new version
//   - a list of all the app's script files, so the browser asks for them all
//     at once instead of finding them one after another
//   - a tiny script that starts loading the family data right away, while the
//     rest of the page is still on its way
// The service worker keeps a copy of those files, so after the first visit
// the app opens straight from the phone and only checks for updates.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT_DIR } from './config.js';
import { getSetting, DEFAULT_TITLE } from './db.js';

const PUBLIC = path.join(ROOT_DIR, 'public');
const NM = path.join(ROOT_DIR, 'node_modules');

// Served path and where the file lives.
function assetFiles() {
  const out = [];
  const walk = (dir, base) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const url = `${base}/${name}`;
      if (fs.statSync(full).isDirectory()) walk(full, url);
      else out.push([url, full]);
    }
  };
  walk(path.join(PUBLIC, 'js'), '/js');
  walk(path.join(PUBLIC, 'css'), '/css');
  walk(path.join(PUBLIC, 'img'), '/img');
  out.push(['/vendor/d3/d3.min.js', path.join(NM, 'd3', 'dist', 'd3.min.js')]);
  out.push(['/vendor/family-chart/family-chart.min.js', path.join(NM, 'family-chart', 'dist', 'family-chart.min.js')]);
  out.push(['/vendor/family-chart/styles/family-chart.css', path.join(NM, 'family-chart', 'dist', 'styles', 'family-chart.css')]);
  for (const f of ['fraunces-latin-wght-normal.woff2', 'fraunces-latin-ext-wght-normal.woff2']) {
    out.push([`/vendor/fonts/${f}`, path.join(NM, '@fontsource-variable', 'fraunces', 'files', f)]);
  }
  return out.filter(([, full]) => fs.existsSync(full));
}

// A little script in the page that asks for the family data before the app's
// scripts have even arrived. api.js picks the answers up (see api.js).
const EARLY = `<script>
(function () {
  try {
    var h = {}, v = localStorage.getItem('viewer-person');
    if (v) h['X-Viewer'] = v;
    var get = function (u) {
      var p = fetch(u, { headers: h, credentials: 'same-origin' })
        .then(function (r) { return r.text().then(function (t) { return { ok: r.ok, status: r.status, text: t }; }); });
      // Offline this fails; the app asks again itself, so keep it quiet.
      p.catch(function () {});
      return p;
    };
    var early = window.__early = { at: Date.now(), '/api/settings': get('/api/settings') };
    var path = (location.hash.replace(/^#/, '').split('#')[0].split('?')[0]) || '/';
    if (location.pathname === '/' && path === '/') early['/api/tree'] = get('/api/tree');
  } catch (e) {}
})();
</script>`;

// Worked out again only when a file changed (so editing files while the
// server runs still shows up).
let cached = null;
function build() {
  const files = assetFiles();
  const pages = [path.join(PUBLIC, 'index.html'), path.join(PUBLIC, 'sw.js')];
  const stamp = [...pages, ...files.map(([, full]) => full)].map((f) => {
    const st = fs.statSync(f);
    return `${st.size}:${st.mtimeMs}`;
  }).join('|');
  if (cached && cached.stamp === stamp) return cached;
  const hash = crypto.createHash('sha1');
  const template = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  hash.update(template);
  const swTemplate = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
  hash.update(swTemplate);
  for (const [url, full] of files) hash.update(url).update(fs.readFileSync(full));
  const id = hash.digest('hex').slice(0, 12);
  const modules = files.filter(([url]) => url.startsWith('/js/')).map(([url]) => url);
  const head = [
    `<meta name="app-build" content="${id}">`,
    ...modules.map((url) => `<link rel="modulepreload" href="${url}">`),
    EARLY,
  ].join('\n  ');
  cached = {
    stamp,
    id,
    assets: ['/', ...files.map(([url]) => url), '/manifest.webmanifest'],
    index: template.replace('</head>', `  ${head}\n</head>`),
    sw: swTemplate.replace("'__BUILD__'", JSON.stringify(id)),
  };
  cached.sw = cached.sw.replace('[/* __ASSETS__ */]', JSON.stringify(cached.assets));
  return cached;
}

export const buildId = () => build().id;

const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\$/g, '$$$$');
const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The page. An invite link gets a nicer preview when it's pasted into a text.
export function sendIndex(req, res, { invite = false } = {}) {
  const title = getSetting('site_title', DEFAULT_TITLE);
  // The site's own name from the start, so the tab and the top bar never
  // show a placeholder first.
  let page = build().index
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeText(title)}</title>`)
    .replace(/(id="site-title">)[^<]*(<\/span>)/, `$1${escapeText(title)}$2`);
  if (invite) {
    const origin = `${req.protocol}://${req.get('host')}`;
    const tags = [
      `<meta property="og:title" content="${escapeAttr(`You're invited to ${title}`)}">`,
      '<meta property="og:description" content="Tap to join the family tree. Your family code is already filled in.">',
      `<meta property="og:image" content="${escapeAttr(`${origin}/img/icon-512.png`)}">`,
      '<meta property="og:type" content="website">',
    ].join('\n  ');
    page = page.replace('</head>', () => `  ${tags}\n</head>`);
  }
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(page);
}

export function sendServiceWorker(_req, res) {
  res.set('Cache-Control', 'no-cache');
  res.set('Service-Worker-Allowed', '/');
  res.type('application/javascript').send(build().sw);
}
