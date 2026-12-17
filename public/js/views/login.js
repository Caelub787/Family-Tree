import { api } from '../api.js';
import { state, loadSettings } from '../app.js';
import { html, setHTML, $, showError } from '../ui.js';

export async function render(app) {
  const s = state.settings;
  const privateSite = !s.can_view;
  setHTML(app, html`
    <div class="page login-page">
      <form class="card-box login-box" id="login-form">
        <h1>${privateSite ? s.site_title : 'Family sign in'}</h1>
        <p class="muted">${privateSite
          ? 'This family archive is private. Please enter the family password.'
          : 'Family members who help build the archive can sign in here to add people, upload documents and use the AI helper.'}</p>
        ${!s.editing_configured ? html`<div class="notice small">No editor password has been set yet. Add <strong>EDIT_PASSWORD</strong> in the Render settings for this site.</div>` : ''}
        ${s.role === 'viewer' ? html`<p class="small">You are signed in to view the site. Enter the editor password to make changes.</p>` : ''}
        <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn btn-primary btn-big">Sign in</button>
      </form>
    </div>`);
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    btn.disabled = true;
    try {
      await api.post('/api/login', { password: e.target.elements.password.value });
      await loadSettings();
      const back = sessionStorage.getItem('after-login');
      sessionStorage.removeItem('after-login');
      location.hash = back && back !== '#/login' ? back : '#/';
    } catch (err) {
      showError(err);
      btn.disabled = false;
    }
  };
}
