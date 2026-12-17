import { api } from './api.js';
import { html, setHTML, $, showError, closeAllModals } from './ui.js';
import * as treeView from './views/tree.js';
import * as peopleView from './views/people.js';
import * as personView from './views/person.js';
import * as documentsView from './views/documents.js';
import * as documentView from './views/document.js';
import * as uploadView from './views/upload.js';
import * as assistantView from './views/assistant.js';
import * as settingsView from './views/settings.js';
import * as loginView from './views/login.js';

export const state = { settings: null };

export async function loadSettings() {
  state.settings = await api.get('/api/settings');
  document.title = state.settings.site_title;
  $('#site-title').textContent = state.settings.site_title;
  drawNav();
  return state.settings;
}

export const isEditor = () => !!state.settings?.is_editor;
export const aiReady = () => !!state.settings?.ai_enabled;
export const canChat = () => aiReady() && (isEditor() || state.settings?.visitors_can_chat);

const routes = [
  { path: /^\/?$/, view: treeView, nav: 'tree' },
  { path: /^\/people$/, view: peopleView, nav: 'people' },
  { path: /^\/person\/(\d+)$/, view: personView, nav: 'people' },
  { path: /^\/documents$/, view: documentsView, nav: 'documents' },
  { path: /^\/document\/(\d+)$/, view: documentView, nav: 'documents' },
  { path: /^\/upload$/, view: uploadView, nav: 'upload', editor: true },
  { path: /^\/assistant$/, view: assistantView, nav: 'assistant' },
  { path: /^\/settings$/, view: settingsView, nav: 'settings', editor: true },
  { path: /^\/login$/, view: loginView, nav: 'login' },
];

function drawNav() {
  const s = state.settings;
  const links = [
    ['tree', '#/', 'Family Tree'],
    ['people', '#/people', 'People'],
    ['documents', '#/documents', 'Documents'],
  ];
  if (canChat()) links.push(['assistant', '#/assistant', 'Ask the AI']);
  if (isEditor()) links.push(['upload', '#/upload', 'Upload'], ['settings', '#/settings', 'Settings']);
  setHTML($('#main-nav'), s.can_view ? links.map(([key, href, label]) => html`<a href="${href}" data-nav="${key}">${label}</a>`) : '');
  setHTML($('#account'), s.role
    ? html`<span class="role-pill">${s.role === 'editor' ? 'Family editor' : 'Signed in'}</span>
        <button class="btn btn-small btn-ghost" id="logout-btn">Sign out</button>`
    : html`<a class="btn btn-small" href="#/login">Family sign in</a>`);
  const out = $('#logout-btn');
  if (out) {
    out.onclick = async () => {
      await api.post('/api/logout');
      await loadSettings();
      route();
    };
  }
}

let cleanup = null;
let currentKey = '';

export async function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const [path, queryString] = hash.split('?');
  const query = new URLSearchParams(queryString || '');
  if (!state.settings) await loadSettings();
  closeAllModals();
  let match = null;
  let found = routes.find((r) => (match = path.match(r.path)));
  const needLogin = (!state.settings.can_view && found?.view !== loginView) || (found?.editor && !isEditor());
  if (needLogin) {
    sessionStorage.setItem('after-login', location.hash);
    found = routes.find((r) => r.view === loginView);
  }
  const app = $('#app');
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === found?.nav));
  if (!found) {
    setHTML(app, html`<div class="page"><h1>Page not found</h1><p><a href="#/">Go to the family tree</a></p></div>`);
    return;
  }
  app.className = `app app-${found.nav}`;
  const key = `${path}?${queryString || ''}`;
  if (key !== currentKey) window.scrollTo(0, 0);
  currentKey = key;
  try {
    cleanup = await found.view.render(app, { params: match ? match.slice(1) : [], query });
  } catch (err) {
    console.error(err);
    setHTML(app, html`<div class="page"><div class="notice notice-error">${err.message || 'Something went wrong.'}</div>
      <p><a href="#/">Back to the family tree</a></p></div>`);
    if (err.status === 401 || err.status === 403) showError(err);
  }
}

export function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

// The header can wrap onto two lines on phones, so measure it for full height pages.
function measureHeader() {
  const h = document.querySelector('.site-header')?.offsetHeight;
  if (h) document.documentElement.style.setProperty('--header-h', `${h}px`);
}
window.addEventListener('resize', measureHeader);
new ResizeObserver(measureHeader).observe(document.querySelector('.site-header'));

window.addEventListener('hashchange', route);
route();
