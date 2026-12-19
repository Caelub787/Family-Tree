// Installing the site as an app: its own icon on the home screen, dock or
// Start menu, and it opens in its own window without the browser bars.
//
// Chrome and Edge (Android, Windows, Mac, Chromebook) can install it with one
// tap through the browser's install prompt. iPhone, iPad and Safari on a Mac
// install from the Share menu, so for those the steps are shown instead.
import { html, $, icon, openModal, toast } from './ui.js';

let deferred = null;
const listeners = new Set();
const NUDGE_KEY = 'app-nudge-hidden-until';

export const onInstallChange = (fn) => listeners.add(fn);
const changed = () => listeners.forEach((fn) => fn());

export const isInstalledApp = () => matchMedia('(display-mode: standalone)').matches
  || matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true;

export function platform() {
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (iOS) return /CriOS|FxiOS|EdgiOS/.test(ua) ? 'ios-other' : 'ios';
  if (/Android/.test(ua)) {
    if (/Firefox/.test(ua)) return 'android-firefox';
    if (/SamsungBrowser/.test(ua)) return 'android-samsung';
    return 'android';
  }
  if (/Firefox/.test(ua)) return 'desktop-firefox';
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return 'mac-safari';
  return 'desktop';
}

// Something we can offer: a one tap install, or steps that work on this browser.
export const canOfferInstall = () => !isInstalledApp() && (!!deferred || platform() !== 'desktop-firefox');

export function startInstallWatch() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    hideNudge(3650);
    changed();
    toast('The app is installed. Look for the tree icon with your other apps.', 'success');
  });
  // The service worker is what lets it install, and open when the internet is down.
  if ('serviceWorker' in navigator) {
    // When a new version of the site is ready, switch to it: right away if
    // you're not in the middle of something, otherwise on your next tap to
    // another page.
    const hadOne = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadOne || window.__reloading) return;
      const active = document.activeElement;
      const busy = document.querySelector('.modal-backdrop') || document.body.classList.contains('typing')
        || (active && active.matches?.('input, textarea, select, [contenteditable="true"]'));
      if (busy) window.__updateReady = true;
      else {
        window.__reloading = true;
        location.reload();
      }
    });
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-get-app]')) installApp();
  });
  setTimeout(showNudge, 5000);
}

export async function installApp() {
  if (deferred) {
    const prompt = deferred;
    deferred = null;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch {
      // The browser said no. The steps still work.
    }
    changed();
    return;
  }
  stepsModal();
}

const shareIcon = html`<svg class="inline-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4"/><path d="M6 11H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1"/></svg>`;

function steps() {
  switch (platform()) {
    case 'ios':
      return html`<ol class="steps">
        <li>Tap the <strong>Share</strong> button ${shareIcon} at the bottom of Safari. If you don't see it, tap <strong>•••</strong> first.</li>
        <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
        <li>Tap <strong>Add</strong>. The tree icon shows up with your other apps.</li>
      </ol>
      <p class="muted small">The app keeps its own sign in, so you'll sign in once more inside it.</p>`;
    case 'ios-other':
      return html`<ol class="steps">
        <li>Tap the <strong>Share</strong> button ${shareIcon} next to the address bar.</li>
        <li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
      </ol>
      <p class="muted small">If you don't see it, open this site in Safari and do it from there. You'll sign in once more inside the app.</p>`;
    case 'android':
      return html`<ol class="steps">
        <li>Tap the <strong>⋮</strong> menu at the top right of Chrome.</li>
        <li>Tap <strong>Install app</strong> (on some phones it says <strong>Add to Home screen</strong>).</li>
        <li>Tap <strong>Install</strong>. The tree icon shows up with your other apps.</li>
      </ol>`;
    case 'android-samsung':
      return html`<ol class="steps">
        <li>Tap the <strong>☰</strong> menu at the bottom right.</li>
        <li>Tap <strong>Add page to</strong>, then <strong>Home screen</strong>.</li>
      </ol>`;
    case 'android-firefox':
      return html`<ol class="steps">
        <li>Tap the <strong>⋮</strong> menu.</li>
        <li>Tap <strong>Add app to Home screen</strong> (or <strong>Install</strong>).</li>
      </ol>`;
    case 'mac-safari':
      return html`<ol class="steps">
        <li>In the menu bar, click <strong>File</strong>, then <strong>Add to Dock</strong>.</li>
        <li>Click <strong>Add</strong>. It opens from the Dock or Launchpad like any other app.</li>
      </ol>
      <p class="muted small">This needs macOS Sonoma or newer. Chrome and Edge can install it too.</p>`;
    case 'desktop-firefox':
      return html`<p>Firefox can't install sites as apps. Open this site in <strong>Chrome</strong> or <strong>Edge</strong> and
        use <strong>Get the app</strong> there, or just bookmark it.</p>`;
    default:
      return html`<ol class="steps">
        <li>Look for the install icon at the right end of the address bar (a screen with a down arrow) and click it.</li>
        <li>No icon? Open the browser's <strong>⋮</strong> or <strong>…</strong> menu and pick <strong>Install</strong>
          (in Chrome it's under <strong>Cast, save and share</strong>, in Edge under <strong>Apps</strong>).</li>
        <li>It opens in its own window and shows up in your Start menu or Applications.</li>
      </ol>`;
  }
}

function stepsModal() {
  openModal({
    title: 'Get the app',
    body: html`<div class="app-steps">
      <div class="app-steps-head"><img src="/img/icon-192.png" alt="" width="56" height="56">
        <p>Put the family archive on your ${/^(ios|android)/.test(platform()) ? 'home screen' : 'computer'} like an app.
          It opens full screen with its own icon, no app store needed.</p></div>
      ${steps()}
    </div>`,
  });
}

/* ---------- The "Get the app" card that shows up once in a while ---------- */

function hideNudge(days) {
  localStorage.setItem(NUDGE_KEY, String(Date.now() + days * 864e5));
  const card = $('#app-nudge');
  if (!card) return;
  card.id = '';
  card.classList.add('leaving');
  setTimeout(() => card.remove(), 260);
}

function showNudge() {
  if (!canOfferInstall() || $('#app-nudge')) return;
  if (Number(localStorage.getItem(NUDGE_KEY) || 0) > Date.now()) return;
  // Not while a popup is open or someone is typing.
  if (document.querySelector('.modal-backdrop') || document.body.classList.contains('typing')) {
    setTimeout(showNudge, 8000);
    return;
  }
  const card = document.createElement('div');
  card.id = 'app-nudge';
  card.className = 'app-nudge';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Get the app');
  card.innerHTML = html`<img src="/img/icon-192.png" alt="" width="42" height="42">
    <div class="app-nudge-text"><strong>Get the app</strong><span>Open the family archive from your ${/^(ios|android)/.test(platform()) ? 'home screen' : 'computer'} like any other app.</span></div>
    <button type="button" class="btn btn-small btn-primary" data-install>${deferred ? 'Install' : 'Show me'}</button>
    <button type="button" class="icon-btn app-nudge-x" data-x aria-label="Not now">${icon('x')}</button>`.toString();
  document.body.appendChild(card);
  $('[data-install]', card).onclick = () => {
    hideNudge(30);
    installApp();
  };
  $('[data-x]', card).onclick = () => hideNudge(60);
}

// A card for pages like Me: install button, or a note that it's already installed.
export function appCard() {
  if (isInstalledApp()) return '';
  return html`<div class="card app-card">
    <img src="/img/icon-192.png" alt="" width="48" height="48">
    <div class="app-card-text"><strong>Get the app</strong>
      <span class="muted small">Put the archive on your phone's home screen or your computer, with its own icon.</span></div>
    <button type="button" class="btn btn-small btn-primary" data-get-app>${icon('download')} Get it</button>
  </div>`;
}
