// "Who are you?" for visitors (and the shared editor password, which has no
// account of its own). Pick yourself on the tree and every person shows how
// they're related to you, like "your grandmother". It's saved on this device
// only, and it only changes the labels, never what anyone can see or do.
// Family accounts don't need this: their account already knows who they are.
import { api } from './api.js';
import { state, me, route, go, loadSettings } from './app.js';
import { html, $, openModal, personPicker, toast, invalidatePeople, getPeopleList, showError } from './ui.js';

// api.js reads the same key and sends it as the X-Viewer header.
export const VIEWER_KEY = 'viewer-person';
const HIDE_KEY = 'viewer-banner-hidden';

// People who came in with a code pick who they are on the "Who are you?" page
// instead (it's kept with their sign in), so this is only for visitors.
export const canPickViewer = () => !me() && !!state.settings?.can_view && !state.settings?.is_family;
export const pickedViewer = () => (canPickViewer() ? Number(localStorage.getItem(VIEWER_KEY)) || null : null);
// Came in with the family code or the editor password (no own account). Who
// they are is kept with their sign in, not on this device.
const codeSession = () => !me() && !!state.settings?.is_family;
// Whether "This is me" shows on a person: visitors and code sessions.
export const canPickSelf = () => codeSession() || canPickViewer();

export function setViewer(id) {
  if (id) localStorage.setItem(VIEWER_KEY, String(id));
  else localStorage.removeItem(VIEWER_KEY);
  invalidatePeople();
}

// The "Who are you?" nudge on the tree can be hidden by people who don't care.
export const viewerNudgeHidden = () => localStorage.getItem(HIDE_KEY) === '1';
export const hideViewerNudge = () => localStorage.setItem(HIDE_KEY, '1');

export async function chooseViewer(id) {
  if (codeSession()) {
    try {
      await api.post('/api/me/as', { person_id: Number(id) });
    } catch (err) {
      showError(err);
      return;
    }
    invalidatePeople();
    await loadSettings().catch(() => {});
    const first = (state.settings?.as_person?.name || '').split(' ')[0];
    toast(first ? `Got it, you're ${first}. Labels now go from you.` : 'Got it.', 'success');
    route();
    return;
  }
  setViewer(id);
  const person = (await getPeopleList(true).catch(() => [])).find((p) => p.id === Number(id));
  toast(`Now everyone shows how they're related to ${person ? person.display_name : 'you'}.`, 'success');
  route();
}

export function clearViewer() {
  if (codeSession()) {
    go('#/whoami');
    return;
  }
  setViewer(null);
  toast('Okay, labels are off. Pick yourself again any time.', 'success');
  route();
}

export function whoAreYouModal() {
  openModal({
    title: 'Who are you?',
    body: html`<p>Find yourself on the tree and every person will show how they're related to you, like "your grandmother" or "your second cousin".</p>
      ${pickedViewer() ? html`<div class="viewer-now">Showing labels for <strong data-now>you</strong>.
        <button type="button" class="link-btn" data-stop>Stop showing labels</button></div>` : ''}
      <div id="viewer-picker"></div>
      <p class="muted small" style="margin-top:12px">This is only saved on this phone or computer. Anyone can change it.
        ${!me() ? html`Not on the tree yet? <a href="#/signup" data-close-link>Make your own sign in</a> and add yourself.` : ''}</p>`,
    onMount(el, close) {
      personPicker($('#viewer-picker', el), {
        placeholder: 'Type your name...',
        onPick: (id) => {
          close();
          chooseViewer(id);
        },
      });
      setTimeout(() => $('#viewer-picker input', el)?.focus({ preventScroll: true }), 50);
      const now = $('[data-now]', el);
      if (now) {
        getPeopleList().then((list) => {
          const p = list.find((x) => x.id === pickedViewer());
          if (p) now.textContent = p.display_name;
        }).catch(() => {});
      }
      const stop = $('[data-stop]', el);
      if (stop) {
        stop.onclick = () => {
          close();
          clearViewer();
        };
      }
      const link = $('[data-close-link]', el);
      if (link) link.addEventListener('click', () => close());
    },
  });
}
