import { api } from './api.js';
import { html, setHTML, $, showError, closeAllModals, icon, avatar, actionSheet, invalidatePeople } from './ui.js';
import * as treeView from './views/tree.js';
import * as peopleView from './views/people.js';
import * as personView from './views/person.js';
import * as documentsView from './views/documents.js';
import * as documentView from './views/document.js';
import * as uploadView from './views/upload.js';
import * as assistantView from './views/assistant.js';
import * as settingsView from './views/settings.js';
import * as loginView from './views/login.js';
import * as meView from './views/me.js';
import * as placeView from './views/place.js';
import * as sortView from './views/sort.js';
import * as importView from './views/import.js';
import * as historyView from './views/history.js';
import * as whoamiView from './views/whoami.js';
import { liveSettingsChanged } from './live.js';
import { installDatePickers } from './datefield.js';
import { installPlacePickers } from './placefield.js';
import { startInstallWatch } from './install.js';
import { pageEntering, loadingBar } from './motion.js';

export const state = { settings: null };

export async function loadSettings() {
  state.settings = await api.get('/api/settings');
  // Relationship labels depend on who is signed in, so fetch the people list fresh next time.
  invalidatePeople();
  document.title = state.settings.site_title;
  // The name under the icon when someone adds it to an iPhone home screen.
  const t = state.settings.site_title;
  $('#app-title')?.setAttribute('content', t.length <= 14 ? t : 'Family Tree');
  $('#site-title').textContent = state.settings.site_title;
  drawNav();
  liveSettingsChanged();
  return state.settings;
}

export const me = () => state.settings?.user || null;
export const isEditor = () => !!state.settings?.is_editor;
export const isFamily = () => !!state.settings?.is_family;
// Can add and change things (editors and family accounts). The family code is for looking only.
export const canChange = () => !!state.settings?.can_change;
export const helpContact = () => state.settings?.help || null;
export const aiReady = () => !!state.settings?.ai_enabled;
export const canUseAI = () => !!state.settings?.ai_can_use;
export const canChat = () => aiReady() && (canUseAI() || !!state.settings?.visitors_can_chat);
export const needsPlacing = () => !!me() && !me().person_id;

// need: 'family' (anyone signed in as family), 'change' (can add and change things),
// 'editor', 'account' (a personal account)
// live: false means the page does not redraw itself when someone else changes
// something, because you are in the middle of a step by step task there.
const routes = [
  { path: /^\/?$/, view: treeView, nav: 'tree', fab: true },
  { path: /^\/people$/, view: peopleView, nav: 'people', fab: true },
  { path: /^\/person\/(\d+)$/, view: personView, nav: 'people', fab: true },
  { path: /^\/documents$/, view: documentsView, nav: 'documents', fab: true },
  { path: /^\/document\/(\d+)$/, view: documentView, nav: 'documents' },
  { path: /^\/upload$/, view: uploadView, nav: 'documents', need: 'change', live: false },
  { path: /^\/assistant$/, view: assistantView, nav: 'assistant', live: false },
  { path: /^\/settings$/, view: settingsView, nav: 'me', need: 'editor' },
  { path: /^\/(login|join|signup)$/, view: loginView, nav: 'me', open: true, live: false },
  { path: /^\/whoami$/, view: whoamiView, nav: 'me', need: 'family', live: false },
  { path: /^\/me$/, view: meView, nav: 'me', need: 'family' },
  { path: /^\/place$/, view: placeView, nav: 'me', need: 'account', live: false },
  { path: /^\/sort$/, view: sortView, nav: 'documents', need: 'change', live: false },
  { path: /^\/import$/, view: importView, nav: 'people', need: 'editor', live: false },
  { path: /^\/history$/, view: historyView, nav: 'me', need: 'editor' },
];

function currentRoute() {
  const hash = location.hash.replace(/^#/, '').split('#')[0] || '/';
  const [path] = hash.split('?');
  let match = null;
  const found = routes.find((r) => (match = path.match(r.path)));
  return { found, match };
}

// Someone else saved a change. Redraw the page you are on, keeping your place.
// Returns true if what is on screen actually changed.
export async function liveRefresh(change) {
  const { found } = currentRoute();
  if (!found) return false;
  if (!allowed(found)) {
    // Like losing editor rights while on an editors only page.
    await route();
    return true;
  }
  if (found.live === false) return false;
  if (found.view.live) {
    const handled = found.view.live(change);
    if (handled === true) {
      const tables = change.tables || [];
      return ['*', 'people', 'parent_child', 'partnerships'].some((t) => tables.includes(t));
    }
    if (handled === 'skip') return false;
  }
  const app = $('#app');
  const before = app.innerHTML;
  const y = window.scrollY;
  await route();
  // Parts of some pages load a moment later, so put the scroll back a few times.
  const restore = () => {
    if (window.scrollY < y) window.scrollTo(0, y);
  };
  restore();
  setTimeout(restore, 250);
  setTimeout(restore, 700);
  return app.innerHTML !== before;
}

function drawNav() {
  const s = state.settings;
  const user = me();
  const links = [
    ['tree', '#/', 'Tree', 'tree'],
    ['people', '#/people', 'People', 'people'],
    ['documents', '#/documents', 'Archive', 'archive'],
  ];
  if (canChat()) links.push(['assistant', '#/assistant', 'Ask AI', 'sparkle']);
  const meLabel = isFamily() ? 'Me' : 'Sign in';
  const meHref = isFamily() ? '#/me' : '#/login';

  const tabbar = $('#tabbar');
  tabbar.hidden = !s.can_view;
  setHTML(tabbar, s.can_view ? [
    ...links.map(([key, href, label, ic]) => html`<a class="tab" href="${href}" data-nav="${key}">
      <span class="tab-icon">${icon(ic)}</span>${label}</a>`),
    html`<a class="tab" href="${meHref}" data-nav="me"><span class="tab-icon">${icon('user')}</span>${meLabel}</a>`,
  ] : '');

  setHTML($('#topnav'), s.can_view ? links.map(([key, href, label, ic]) => html`<a href="${href}" data-nav="${key}">${icon(ic)}${label}</a>`) : '');

  const name = user?.display_name || s.as_person?.name || (s.role === 'editor' ? 'Editor' : 'Family');
  setHTML($('#top-actions'), html`
    ${canChange() ? html`<button class="btn btn-clay btn-small top-add" id="top-add">${icon('plus')} Add</button>` : ''}
    ${isFamily()
      ? html`<a class="account-btn" href="#/me" data-nav="me">${avatar({ display_name: name }, 'xs')}<span class="name">${name}</span></a>`
      : s.can_view ? html`<a class="btn btn-small account-btn" href="#/login">Sign in</a>` : ''}`);
  const add = $('#top-add');
  if (add) add.onclick = openAddMenu;
}

function currentPersonId() {
  const m = location.hash.match(/^#\/person\/(\d+)/) || location.hash.match(/[?&]person=(\d+)/);
  return m ? Number(m[1]) : null;
}

// The + button. What it offers depends on where you are and who you are.
export async function openAddMenu() {
  const personId = currentPersonId();
  const { addRelativeModal, editPersonModal } = await import('./forms.js');
  const actions = [
    {
      icon: 'camera', clay: true, title: 'Scan or upload papers',
      sub: 'Take photos of letters, photos and clippings, or pick files', href: `#/upload${personId ? `?person=${personId}` : ''}`,
    },
  ];
  actions.push({
    icon: 'stack', title: 'Sort photos', sub: 'Go through photos one at a time and say who is in them', href: '#/sort',
  });
  if (needsPlacing()) {
    actions.push({ icon: 'userPlus', title: 'Add yourself to the tree', sub: 'Find your spot and fill in anyone in between', href: '#/place' });
  }
  const relativeOf = personId || me()?.person_id;
  if (relativeOf) {
    actions.push({
      icon: 'people', title: personId ? 'Add a relative of this person' : 'Add one of your relatives',
      sub: 'A parent, child, brother, sister or partner',
      onClick: async () => {
        try {
          const detail = await api.get(`/api/people/${relativeOf}`);
          addRelativeModal(detail, { onSaved: () => route() });
        } catch (err) {
          showError(err);
        }
      },
    });
  }
  actions.push({
    icon: 'plus', title: 'Add someone new', sub: 'Start a person who is not linked to anyone yet',
    onClick: () => editPersonModal(null, { onSaved: (id) => { location.hash = `#/person/${id}`; } }),
  });
  if (isEditor()) {
    actions.push({
      icon: 'tree', title: 'Bring in family tree files', sub: 'Add trees from Ancestry and other sites, and link them up', href: '#/import',
    });
  }
  actionSheet('Add to the archive', actions);
}

function drawFab(show) {
  const root = $('#fab-root');
  if (!show) {
    root.innerHTML = '';
    return;
  }
  if ($('.fab', root)) return;
  setHTML(root, html`<button class="fab" aria-label="Add to the archive">${icon('plus')}</button>`);
  $('.fab', root).onclick = openAddMenu;
}

let cleanup = null;
let currentKey = '';

// The site restarts for a minute or two after each update. Instead of an
// error, the page says so, checks every few seconds, and opens by itself
// once the site is back.
let waitingForServer = false;
function showRestarting(app) {
  setHTML(app, html`<div class="page narrow"><div class="empty-hero" id="server-wait">
    <img src="/img/icon.svg" alt="">
    <h1>Back in a moment</h1>
    <p class="muted">The archive is restarting, which takes a minute or two after an update.
      This page opens by itself as soon as it's back.</p>
    <p class="muted"><span class="spinner"></span> Waiting for it</p>
    <button class="btn" id="retry">Try now</button></div></div>`);
  $('#retry').onclick = () => route();
  waitForServer();
}

async function waitForServer() {
  if (waitingForServer) return;
  waitingForServer = true;
  let back = false;
  try {
    while (!back && document.getElementById('server-wait')) {
      await new Promise((r) => setTimeout(r, 4000));
      try {
        const res = await fetch('/healthz', { cache: 'no-store' });
        back = res.ok && (await res.text()) === 'ok';
      } catch {
        back = false;
      }
    }
  } finally {
    waitingForServer = false;
  }
  if (back && document.getElementById('server-wait')) route();
}

function allowed(found) {
  const s = state.settings;
  if (found.open) return true;
  if (!s.can_view) return false;
  if (found.need === 'family') return isFamily();
  if (found.need === 'change') return canChange();
  if (found.need === 'editor') return isEditor();
  if (found.need === 'account') return !!me();
  return true;
}

export async function route() {
  // A second # (like #/person/4#leads) only says where to scroll to on the page.
  const hash = location.hash.replace(/^#/, '').split('#')[0] || '/';
  const [path, queryString] = hash.split('?');
  const query = new URLSearchParams(queryString || '');
  if (!state.settings) {
    try {
      await loadSettings();
    } catch (err) {
      if (err.restarting) {
        showRestarting($('#app'));
        return;
      }
      // Usually no internet, like opening the installed app on a plane.
      // It opens by itself when the internet comes back.
      if (!err.status) window.addEventListener('online', () => !state.settings && route(), { once: true });
      setHTML($('#app'), html`<div class="page narrow"><div class="empty-hero">
        <img src="/img/icon.svg" alt="">
        <h1>Can't reach the archive</h1>
        <p class="muted">${err.status ? err.message : 'It looks like there is no internet right now. Connect and it will open.'}</p>
        <button class="btn btn-primary" id="retry">Try again</button></div></div>`);
      $('#retry').onclick = () => route();
      return;
    }
  }
  closeAllModals();
  let match = null;
  let found = routes.find((r) => (match = path.match(r.path)));
  const app = $('#app');
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;

  if (found && !allowed(found)) {
    if ((found.need === 'change' || found.need === 'account') && isFamily() && !canChange()) {
      const help = helpContact();
      setHTML(app, html`<div class="page narrow"><div class="empty-hero">
        <img src="/img/icon.svg" alt="">
        <h1>Just for looking</h1>
        <p class="muted">The family code lets you see everything, but only editors can add or change things.
          ${help ? html`If you have something to add, text ${help.name || 'us'} at ${help.phone}.` : 'If you have something to add, ask whoever sent you the link.'}</p>
        <a class="btn btn-primary" href="#/">Back to the tree</a></div></div>`);
      return;
    }
    if (found.need === 'editor' && isFamily()) {
      setHTML(app, html`<div class="page narrow"><h1>Editors only</h1>
        <p class="muted">Only family editors can open this page. Ask whoever runs the site if you need to change something here.</p>
        <a class="btn" href="#/me">Back to your page</a></div>`);
      return;
    }
    if (found.need === 'account' && isFamily()) {
      setHTML(app, html`<div class="page narrow"><h1>Make your own account first</h1>
        <p class="muted">You are signed in with the shared editor password. To put yourself on the tree, make a personal account.
          Use the editor password as the family code and you will still be an editor.</p>
        <a class="btn btn-primary" href="#/signup">Make my account</a></div>`);
      return;
    }
    sessionStorage.setItem('after-login', location.hash || '#/');
    match = ['', 'login'];
    found = routes.find((r) => r.view === loginView);
  }

  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === found?.nav));
  drawFab(found?.fab && canChange());
  if (!found) {
    setHTML(app, html`<div class="page"><h1>Page not found</h1><p><a href="#/">Go to the family tree</a></p></div>`);
    return;
  }
  app.className = `app app-${found.nav}${found.view === treeView ? ' app-tree' : ''}`;
  if (found.view === assistantView) app.classList.add('app-assistant');
  const key = `${path}?${queryString || ''}`;
  const moved = key !== currentKey;
  if (moved) window.scrollTo(0, 0);
  currentKey = key;
  // A new page eases in. A live update redrawing this page doesn't.
  if (moved) {
    pageEntering(app);
    loadingBar(true);
  }
  try {
    cleanup = await found.view.render(app, { params: match ? match.slice(1) : [], query, path });
  } catch (err) {
    console.error(err);
    if (err.restarting) showRestarting(app);
    else {
      const needsSignIn = (err.status === 401 || err.status === 403) && !isFamily();
      setHTML(app, html`<div class="page narrow"><div class="notice notice-error">${err.message || 'Something went wrong.'}</div>
        <div class="action-row">
          ${needsSignIn ? html`<a class="btn btn-primary" href="#/login">Sign in</a>` : ''}
          <a class="btn" href="#/">Back to the family tree</a>
        </div></div>`);
    }
  }
  if (moved) {
    loadingBar(false);
    pageEntering(app);
  }
}

export function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

export async function signOut() {
  await api.post('/api/logout');
  sessionStorage.removeItem('tree-main');
  await loadSettings();
  go('#/');
}

// Phones: while the keyboard is up, hide the bottom bars so they don't float
// over the page, and keep popups inside the part of the screen you can see.
function watchKeyboard() {
  const typingTarget = (el) => !!el && (el.matches('textarea, [contenteditable="true"]')
    || (el.matches('input') && !/^(checkbox|radio|button|submit|file|range|color|hidden)$/.test(el.type)));
  const touch = matchMedia('(pointer: coarse)').matches;
  let timer = null;
  document.addEventListener('focusin', (e) => {
    if (!touch || !typingTarget(e.target)) return;
    clearTimeout(timer);
    document.body.classList.add('typing');
  });
  document.addEventListener('focusout', (e) => {
    if (!touch || !typingTarget(e.target)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!typingTarget(document.activeElement)) document.body.classList.remove('typing');
    }, 120);
  });
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const update = () => {
    root.style.setProperty('--vv-h', `${Math.round(vv.height)}px`);
    root.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
}

// Invite links look like /join/maple-river-42. Turn that into the app's own
// address, so the code box gets filled in.
const invite = location.pathname.match(/^\/join\/([^/?#]+)\/?$/);
if (invite) history.replaceState(null, '', `/#/join?code=${invite[1]}`);

installDatePickers();
installPlacePickers();
startInstallWatch();
watchKeyboard();
window.addEventListener('hashchange', () => {
  // A new version came in while you were busy: pick it up now.
  if (window.__updateReady && !window.__reloading) {
    window.__reloading = true;
    location.reload();
    return;
  }
  route();
});
window.addEventListener('online', () => {
  if (!state.settings) route();
});
route();
