// The front door. Strangers see "Family only" and one box for the code:
// the family code lets you look around, the editor password lets you change
// things. Then you pick who you are on the tree (see whoami.js).
// Family accounts (a name and password of your own) still sign in here too.
import { api } from '../api.js';
import { state, loadSettings, go, me, isFamily, isEditor, signOut } from '../app.js';
import { html, setHTML, $, $$, showError, busy, avatar, icon } from '../ui.js';
import { canOfferInstall } from '../install.js';
import { forgotModal } from '../help.js';

export async function render(app, { params, query }) {
  const s = state.settings;
  const invite = params[0] === 'join' ? (query.get('code') || '').trim() : '';

  // Already in: say so instead of showing the forms again.
  const user = me();
  if (user || isFamily()) {
    const name = user ? (user.display_name || user.username) : s.as_person?.name;
    setHTML(app, html`<div class="auth-page"><div class="empty-hero">
      ${avatar({ display_name: name || (isEditor() ? 'Editor' : 'Family') }, 'lg')}
      <h1>You're already in</h1>
      <p class="muted">${invite ? 'This invite is for someone new. ' : ''}${name ? `You're signed in as ${name}.` : `You came in with the ${isEditor() ? 'editor password' : 'family code'}.`}</p>
      <div class="action-row center-row">
        <a class="btn btn-primary" href="#/">Go to the tree</a>
        ${!user ? html`<a class="btn" href="#/whoami">${name ? 'Not you?' : 'Pick who you are'}</a>` : html`<a class="btn" href="#/me">Your account</a>`}
        <button type="button" class="btn btn-ghost" id="sign-out">Sign out</button>
      </div></div></div>`);
    $('#sign-out').onclick = () => signOut().catch(showError);
    return;
  }

  let mode = params[0] === 'signup' ? 'signup' : 'code';
  let codeError = '';

  const draw = () => {
    setHTML(app, html`
      <div class="auth-page gate-page">
        <div class="gate-card">
          <div class="gate-badge">${icon('lock')}</div>
          <p class="gate-kicker">${s.can_view ? 'Welcome, family' : 'Family only'}</p>
          <h1>${s.site_title}</h1>
          ${mode === 'code' ? codeForm() : mode === 'account' ? accountForm() : signupForm()}
        </div>
        ${canOfferInstall() ? html`<p class="center small" style="margin-top:18px"><button type="button" class="link-btn" data-get-app>${icon('download')} Get the app for your phone or computer</button></p>` : ''}
      </div>`);
    $$('[data-mode]').forEach((b) => {
      b.onclick = () => {
        mode = b.dataset.mode;
        codeError = '';
        history.replaceState(null, '', mode === 'signup' ? '#/signup' : '#/login');
        draw();
        $('#auth-form input')?.focus();
      };
    });
    $$('[data-forgot]').forEach((b) => {
      b.onclick = () => forgotModal({ account: b.dataset.forgot === 'account' });
    });
    const show = $('#show-code');
    if (show) {
      show.onclick = () => {
        const input = $('#auth-form input[name=code]');
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        show.setAttribute('aria-pressed', String(!showing));
        show.classList.toggle('on', !showing);
      };
    }
    $('#auth-form').onsubmit = submit;
  };

  const codeForm = () => html`
    <p class="gate-intro">${s.can_view
      ? "Type the family code to see everyone and every paper, including the living family's details."
      : "This is a private place for our family's photos, letters and stories. Type the family code to come in."}</p>
    <form class="form" id="auth-form" data-kind="code">
      ${!s.editing_configured && !s.joining_on ? html`<div class="notice small">No code has been set up yet. Add <strong>EDIT_PASSWORD</strong> in the Render settings for this site.</div>` : ''}
      <label>Family code
        <span class="code-field">
          <input type="password" name="code" value="${invite}" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" required>
          <button type="button" class="icon-btn" id="show-code" aria-label="Show the code" aria-pressed="false">${icon('eye')}</button>
        </span>
      </label>
      ${codeError ? html`<div class="notice notice-error small">${codeError}</div>` : ''}
      <button class="btn btn-primary btn-big btn-block">Come in</button>
      <p class="small center gate-links"><button type="button" class="link-btn" data-forgot="code">Forgot the code?</button></p>
    </form>
    <p class="gate-foot small"><button type="button" class="link-btn" data-mode="account">I have my own account</button></p>`;

  const accountForm = () => html`
    <p class="gate-intro">Sign in with the name and password you picked when you made your account.</p>
    <form class="form" id="auth-form" data-kind="login">
      <label>Your sign in name<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn btn-primary btn-big btn-block">Sign in</button>
      <p class="small center gate-links"><button type="button" class="link-btn" data-forgot="account">Forgot your password?</button></p>
    </form>
    <p class="gate-foot small"><button type="button" class="link-btn" data-mode="code">${icon('left')} Use the family code instead</button></p>`;

  const signupForm = () => html`
    <p class="gate-intro">Make your own sign in. You'll need the family code or the editor password.</p>
    <form class="form" id="auth-form" data-kind="join">
      ${!s.joining_on ? html`<div class="notice small">Joining is turned off right now. Whoever runs the site can turn it on in Settings and give you the family code.</div>` : ''}
      <label>Family code<input name="code" value="${query.get('code') || ''}" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>
      <label>Your name<input name="display_name" autocomplete="name" required>
        <span class="hint">How the family knows you, like Aunt Sue or Sam Reed.</span></label>
      <label>Pick a sign in name<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
        <span class="hint">No spaces. Your email works too.</span></label>
      <label>Pick a password<input type="password" name="password" autocomplete="new-password" minlength="6" required>
        <span class="hint">At least 6 characters.</span></label>
      <button class="btn btn-clay btn-big btn-block">Make my account</button>
    </form>
    <p class="gate-foot small"><button type="button" class="link-btn" data-mode="code">${icon('left')} Back</button></p>`;

  async function comeIn(code, btn) {
    if (btn) busy(btn, true, 'Opening...');
    try {
      await api.post('/api/login', { password: code });
      await loadSettings();
      go('#/whoami');
    } catch (err) {
      if (err.status === 401 && invite && code === invite) {
        codeError = "This invite link has an old code. Ask for the newest one, or type it here.";
      } else if (err.status === 401 || err.status === 429) codeError = err.message;
      else {
        showError(err);
        codeError = '';
      }
      draw();
      const input = $('#auth-form input[name=code]');
      if (input && codeError) {
        input.value = '';
        input.focus();
      }
    }
  }

  async function submit(e) {
    e.preventDefault();
    const form = e.target;
    const btn = $('button.btn-big', form);
    const kind = form.dataset.kind;
    const data = Object.fromEntries(new FormData(form));
    if (kind === 'code') return comeIn(String(data.code || '').trim(), btn);
    busy(btn, true, kind === 'join' ? 'Making your account...' : 'Signing in...');
    try {
      if (kind === 'join') await api.post('/api/join', data);
      else await api.post('/api/login', { username: data.username, password: data.password });
      await loadSettings();
      const back = sessionStorage.getItem('after-login');
      sessionStorage.removeItem('after-login');
      if (kind === 'join') go('#/place');
      else go(back && !/^#\/(login|join|signup|whoami)/.test(back) ? back : '#/');
    } catch (err) {
      showError(err);
      busy(btn, false);
    }
  }

  draw();
  // An invite link: the code is already here, so go straight in.
  if (invite && mode === 'code') {
    history.replaceState(null, '', '#/login');
    comeIn(invite, $('#auth-form button.btn-big'));
  }
}
