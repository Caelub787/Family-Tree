// Live updates. The page keeps one connection open to the server. When
// someone else saves a change, the page you are looking at refreshes itself,
// but never while a popup is open or you are in the middle of typing.
import { clientId } from './api.js';
import { state, loadSettings, liveRefresh } from './app.js';
import { html, setHTML, toast, icon, invalidatePeople } from './ui.js';

let source = null;
let opened = false;
let retryTimer = null;
let pending = null;
let applyTimer = null;
let typed = false;
let lastToast = 0;
let familyWhenOpened = null;

const modalRoot = () => document.getElementById('modal-root');
const appEl = () => document.getElementById('app');

function typingTarget(el) {
  return !!el && (el.matches('textarea, [contenteditable="true"], select')
    || (el.matches('input') && !/^(checkbox|radio|button|submit|file|range|color|hidden)$/.test(el.type)));
}

// catchUp: refresh once connected, for changes made while we weren't listening.
export function startLive({ catchUp = false } = {}) {
  stopLive();
  if (!state.settings?.can_view || typeof EventSource === 'undefined') return;
  familyWhenOpened = !!state.settings.is_family;
  opened = catchUp;
  const es = new EventSource(`/api/live?client=${encodeURIComponent(clientId)}`);
  source = es;
  es.addEventListener('open', () => {
    // After a dropped connection, catch up on anything that was missed.
    if (opened) queue({ tables: ['*'], people: [], docs: [], who: '' }, { quiet: true });
    opened = true;
  });
  es.addEventListener('change', (e) => {
    let change;
    try {
      change = JSON.parse(e.data);
    } catch {
      return;
    }
    // This tab made it, and has already updated itself.
    if (change.mine) return;
    queue(change);
  });
  es.onerror = () => {
    // A dropped connection reconnects by itself. If the server turned us away
    // (signed out, the site went private), the browser gives up, so try later.
    if (es.readyState === EventSource.CLOSED && source === es) {
      source = null;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (!source) startLive();
      }, 20000);
    }
  };
}

export function stopLive() {
  clearTimeout(retryTimer);
  source?.close();
  source = null;
}

// Signing in or out changes what this page may hear (like who made a change).
export function liveSettingsChanged() {
  const family = !!state.settings?.is_family;
  if (!state.settings?.can_view) stopLive();
  else if (!source || family !== familyWhenOpened) startLive();
}

function merge(a, b) {
  if (!a) return { ...b, quiet: !!b.quiet };
  const uniq = (x, y) => [...new Set([...(x || []), ...(y || [])])];
  return {
    tables: uniq(a.tables, b.tables),
    people: uniq(a.people, b.people),
    docs: uniq(a.docs, b.docs),
    who: b.who || a.who,
    quiet: a.quiet && b.quiet,
  };
}

function queue(change, { quiet = false } = {}) {
  pending = merge(pending, { ...change, quiet });
  clearTimeout(applyTimer);
  // Wait a moment so a burst of changes (like a big import) refreshes once.
  applyTimer = setTimeout(() => apply(), 400);
}

function holdReason() {
  if (modalRoot()?.children.length) return 'popup';
  const active = document.activeElement;
  if (typingTarget(active) && appEl()?.contains(active)) return 'focus';
  if (typed || appEl()?.querySelector('[data-live-hold]')) return 'typed';
  return '';
}

async function apply({ force = false } = {}) {
  if (!pending) return;
  const reason = force ? '' : holdReason();
  if (reason) {
    // A popup or a box you are typing in: wait for it to close. Something typed
    // on the page itself: ask first, since refreshing would lose it.
    if (reason === 'typed') showBar();
    return;
  }
  const change = pending;
  pending = null;
  hideBar();
  invalidatePeople();
  const tables = change.tables || [];
  if (tables.includes('*') || tables.includes('settings') || tables.includes('users')) {
    try {
      await loadSettings();
    } catch {
      // Keep the old settings until the next change.
    }
  }
  let changedPage = false;
  try {
    changedPage = await liveRefresh(change);
  } catch {
    return;
  }
  typed = false;
  if (changedPage && !change.quiet && Date.now() - lastToast > 8000) {
    lastToast = Date.now();
    toast(change.who ? `Updated just now by ${change.who}` : 'This page was just updated.', 'info', 3000);
  }
}

function showBar() {
  let bar = document.getElementById('live-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'live-bar';
    bar.className = 'live-bar';
    bar.setAttribute('role', 'status');
    document.body.appendChild(bar);
  }
  setHTML(bar, html`<span>${pending?.who ? `${pending.who} made changes` : 'There are new changes'}</span>
    <button type="button" class="live-bar-show">${icon('refresh')} Show them</button>
    <button type="button" class="live-bar-x" aria-label="Not now">${icon('x')}</button>`);
  bar.querySelector('.live-bar-show').onclick = () => apply({ force: true });
  bar.querySelector('.live-bar-x').onclick = () => bar.remove();
}

function hideBar() {
  document.getElementById('live-bar')?.remove();
}

function watchForQuietMoments() {
  // A popup closed: apply anything that came in while it was open.
  new MutationObserver(() => {
    if (pending && !modalRoot().children.length) setTimeout(() => apply(), 150);
  }).observe(modalRoot(), { childList: true });
  // Left a box you were typing in.
  document.addEventListener('focusout', (e) => {
    if (!pending || !typingTarget(e.target)) return;
    setTimeout(() => apply(), 200);
  });
  // Typing on the page (not in a popup) means a refresh could throw it away.
  const markTyped = (e) => {
    if (!appEl()?.contains(e.target) || e.target.closest('[data-live-ignore]')) return;
    if (e.target.matches('input[type=file]')) return;
    typed = true;
  };
  document.addEventListener('input', markTyped, true);
  document.addEventListener('change', markTyped, true);
  // A new page (or a page redrawing itself after a save) loads fresh anyway.
  // This runs just before the page draws, so it gets the newest people list.
  window.addEventListener('hashchange', () => {
    typed = false;
    hideBar();
    if (!pending) return;
    invalidatePeople();
    const tables = pending.tables || [];
    if (tables.includes('*') || tables.includes('settings') || tables.includes('users')) setTimeout(() => apply(), 300);
    else pending = null;
  });
  // A tab left in the background lets go of its connection after a minute, so
  // idle tabs don't tie up the server. Coming back, it reconnects and catches up.
  let hiddenTimer = null;
  let droppedWhileHidden = false;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(hiddenTimer);
    if (document.visibilityState === 'hidden') {
      hiddenTimer = setTimeout(() => {
        if (source) {
          stopLive();
          droppedWhileHidden = true;
        }
      }, 60000);
      return;
    }
    if (!source && state.settings?.can_view) {
      startLive({ catchUp: droppedWhileHidden });
      droppedWhileHidden = false;
    }
  });
}

watchForQuietMoments();
