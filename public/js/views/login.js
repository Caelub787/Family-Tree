import { api } from '../api.js';
import { state, loadSettings, go, me, signOut } from '../app.js';
import { html, setHTML, $, $$, showError, busy, avatar, icon } from '../ui.js';
import { canOfferInstall } from '../install.js';

export async function render(app, { params, query }) {
  const s = state.settings;
  // Already signed in: say so instead of showing the forms again.
  const user = me();
  if (user) {
    setHTML(app, html`<div class="auth-page"><div class="empty-hero">
      ${avatar({ display_name: user.display_name || user.username }, 'lg')}
      <h1>You're signed in</h1>
      <p class="muted">You're signed in as ${user.display_name || user.username}.</p>
      <div class="action-row center-row">
        <a class="btn btn-primary" href="#/">Go to the tree</a>
        <a class="btn" href="#/me">Your account</a>
        <button type="button" class="btn btn-ghost" id="sign-out">Sign out</button>
      </div></div></div>`);
    $('#sign-out').onclick = () => signOut().catch(showError);
    return;
  }
  let mode = params[0] === 'join' ? 'join' : 'login';
  let shared = !s.can_view && !s.joining_on;

  const draw = () => {
    setHTML(app, html`
      <div class="auth-page">
        <div class="empty-hero">
          <img src="/img/icon.svg" alt="">
          <h1>${s.site_title}</h1>
          <p class="muted">${!s.can_view
            ? 'This family archive is private. Sign in or join to look around.'
            : 'Sign in to add papers and photos, put yourself on the tree, and fill in your side of the family.'}</p>
        </div>
        <div class="auth-card">
          <div class="tabs-seg" role="tablist">
            <button type="button" class="${mode === 'login' ? 'on' : ''}" data-mode="login" role="tab">Sign in</button>
            <button type="button" class="${mode === 'join' ? 'on' : ''}" data-mode="join" role="tab">Join the family</button>
          </div>
          ${mode === 'login' ? (shared ? sharedForm() : loginForm()) : joinForm()}
        </div>
        ${canOfferInstall() ? html`<p class="center small" style="margin-top:18px"><button type="button" class="link-btn" data-get-app>${icon('download')} Get the app for your phone or computer</button></p>` : ''}
      </div>`);
    $$('[data-mode]').forEach((b) => {
      b.onclick = () => {
        mode = b.dataset.mode;
        history.replaceState(null, '', `#/${mode}`);
        draw();
      };
    });
    const toggle = $('#toggle-shared');
    if (toggle) {
      toggle.onclick = () => {
        shared = !shared;
        draw();
      };
    }
    $('#auth-form').onsubmit = submit;
  };

  const loginForm = () => html`<form class="form" id="auth-form" data-kind="login">
      <label>Your sign in name<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn btn-primary btn-big btn-block">Sign in</button>
      <p class="small center" style="margin-top:14px"><button type="button" class="link-btn" id="toggle-shared">I have the shared family password instead</button></p>
      <p class="muted small center">Forgot your password? Ask whoever runs the site to make you a new one.</p>
    </form>`;

  const sharedForm = () => html`<form class="form" id="auth-form" data-kind="shared">
      ${!s.editing_configured && !s.site_password_on ? html`<div class="notice small">No shared password has been set up yet. Add <strong>EDIT_PASSWORD</strong> in the Render settings for this site.</div>` : ''}
      <label>Shared family password<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn btn-primary btn-big btn-block">Sign in</button>
      <p class="small center" style="margin-top:14px"><button type="button" class="link-btn" id="toggle-shared">Sign in with my own account</button></p>
    </form>`;

  const joinForm = () => html`<form class="form" id="auth-form" data-kind="join">
      ${!s.joining_on ? html`<div class="notice small">Joining is turned off right now. Whoever runs the site can turn it on in Settings and give you the family code.</div>` : ''}
      <label>Family code<input name="code" value="${query.get('code') || ''}" autocomplete="off" autocapitalize="none" spellcheck="false" required>
        <span class="hint">Ask whoever runs the site. It is two words and a number, like maple-river-42.</span></label>
      <label>Your name<input name="display_name" autocomplete="name" required>
        <span class="hint">How the family knows you, like Aunt Sue or Sam Reed.</span></label>
      <label>Pick a sign in name<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
        <span class="hint">No spaces. Your email works too.</span></label>
      <label>Pick a password<input type="password" name="password" autocomplete="new-password" minlength="6" required>
        <span class="hint">At least 6 characters.</span></label>
      <button class="btn btn-clay btn-big btn-block">Join</button>
    </form>`;

  async function submit(e) {
    e.preventDefault();
    const form = e.target;
    const btn = $('button.btn-big', form);
    const kind = form.dataset.kind;
    const data = Object.fromEntries(new FormData(form));
    busy(btn, true, kind === 'join' ? 'Joining...' : 'Signing in...');
    try {
      if (kind === 'join') await api.post('/api/join', data);
      else if (kind === 'shared') await api.post('/api/login', { password: data.password });
      else await api.post('/api/login', { username: data.username, password: data.password });
      await loadSettings();
      const back = sessionStorage.getItem('after-login');
      sessionStorage.removeItem('after-login');
      if (kind === 'join') go('#/place');
      else go(back && !/^#\/(login|join)/.test(back) ? back : '#/');
    } catch (err) {
      showError(err);
      busy(btn, false);
    }
  }

  draw();
}
