import { api } from '../api.js';
import { isEditor, loadSettings, signOut } from '../app.js';
import {
  html, setHTML, $, $$, avatar, showError, toast, busy, confirmDialog, formData, icon, personRow, invalidatePeople,
} from '../ui.js';
import { editPersonModal } from '../forms.js';
import { appCard } from '../install.js';

export async function render(app) {
  const data = await api.get('/api/me');
  const user = data.user;

  if (!user) {
    // Signed in with the shared editor password, so there is no personal account yet.
    setHTML(app, html`
      <div class="page narrow">
        <div class="me-hero">${avatar({ display_name: 'Editor' }, 'lg')}
          <div><h1>Family editor</h1><div class="muted">Signed in with the shared editor password</div></div></div>
        <div class="cta-card">
          <h2>Make your own account</h2>
          <p>With your own account you can put yourself on the tree and see how everyone is related to you.
            Use the editor password as the family code and you will stay an editor.</p>
          <a class="btn btn-big" href="#/join">Make my account</a>
        </div>
        ${appCard()}
        <div class="list">
          ${isEditor() ? html`<a class="row" href="#/history"><span class="row-text"><span class="row-title">Change history</span><span class="row-sub">See every change and undo mistakes</span></span><span class="row-end">${icon('refresh')}</span></a>
          <a class="row" href="#/settings"><span class="row-text"><span class="row-title">Settings</span><span class="row-sub">Family accounts, AI, backups</span></span><span class="row-end">${icon('settings')}</span></a>` : ''}
          <button class="row" id="sign-out"><span class="row-text"><span class="row-title">Sign out</span></span><span class="row-end">${icon('logout')}</span></button>
        </div>
      </div>`);
    $('#sign-out').onclick = signOut;
    return;
  }

  const person = data.person;
  setHTML(app, html`
    <div class="page narrow">
      <div class="me-hero">
        ${avatar(person || { display_name: user.display_name }, 'lg')}
        <div>
          <h1>${user.display_name}</h1>
          <div class="muted">${user.username} · ${user.role === 'editor' ? 'Family editor' : 'Family member'}</div>
        </div>
      </div>

      ${person ? html`
        <div class="section-head"><h2>You on the tree</h2></div>
        <div class="list">${personRow({ ...person, is_me: true }, { sub: person.life_span || 'Tap to see your page' })}</div>
        <div class="action-row" style="margin-top:10px">
          <a class="btn btn-small btn-primary" href="#/?person=${person.id}">${icon('tree')} Show me in the tree</a>
          <button class="btn btn-small" id="edit-me">${icon('edit')} Edit my details</button>
          <a class="btn btn-small" href="#/upload?person=${person.id}">${icon('camera')} Add my photos</a>
        </div>
        <p class="small muted">Not you? <button class="link-btn" id="unclaim">Unlink me from ${person.display_name}</button></p>`
      : html`
        <div class="cta-card">
          <h2>Put yourself on the tree</h2>
          <p>Pick the closest relative who is already on it, and we will help you add yourself and anyone in between.</p>
          <a class="btn btn-big" href="#/place">${icon('userPlus')} Add myself</a>
        </div>
        ${data.suggestions.length ? html`
          <div class="section-head"><h2>Is one of these you?</h2></div>
          <div class="list">${data.suggestions.map((p) => personRow(p, {
            tag: 'button', attrs: `data-claim="${p.id}"`, sub: p.life_span || 'Already on the tree',
            end: html`<span class="btn btn-small btn-clay">That's me</span>`,
          }))}</div>` : ''}`}

      <div class="section">
        <div class="section-head"><h2>Your account</h2></div>
        <div class="card">
          <form class="form" id="name-form">
            <label>Your name<input name="display_name" value="${user.display_name}" required></label>
            <button class="btn btn-small">Save name</button>
          </form>
          <details class="more" style="margin-bottom:0"><summary>Change password</summary>
            <form class="form" id="pw-form">
              <label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
              <label>New password<input type="password" name="next" autocomplete="new-password" minlength="6" required></label>
              <button class="btn btn-small">Change password</button>
              <p class="hint">This signs you out on your other phones and computers.</p>
            </form>
          </details>
        </div>
      </div>

      ${appCard()}
      <div class="list section">
        ${isEditor() ? html`<a class="row" href="#/history"><span class="row-text"><span class="row-title">Change history</span><span class="row-sub">See every change and undo mistakes</span></span><span class="row-end">${icon('refresh')}</span></a>
          <a class="row" href="#/settings"><span class="row-text"><span class="row-title">Settings</span><span class="row-sub">Family accounts, AI, backups</span></span><span class="row-end">${icon('settings')}</span></a>` : ''}
        <button class="row" id="sign-out"><span class="row-text"><span class="row-title">Sign out</span></span><span class="row-end">${icon('logout')}</span></button>
      </div>
    </div>`);

  $('#sign-out').onclick = signOut;
  const editMe = $('#edit-me');
  if (editMe) {
    editMe.onclick = async () => {
      const detail = await api.get(`/api/people/${person.id}`);
      editPersonModal(detail.person, { onSaved: () => render(app) });
    };
  }
  const unclaim = $('#unclaim');
  if (unclaim) {
    unclaim.onclick = async () => {
      const ok = await confirmDialog(`Unlink your account from ${person.full_name}? They stay on the tree. You can then pick the right person.`, { okText: 'Unlink me' });
      if (!ok) return;
      try {
        await api.del('/api/me/claim');
        await loadSettings();
        invalidatePeople();
        render(app);
      } catch (err) {
        showError(err);
      }
    };
  }
  $$('[data-claim]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api.post('/api/me/claim', { person_id: Number(b.dataset.claim) });
        await loadSettings();
        invalidatePeople();
        toast('Welcome! You are on the tree now.', 'success');
        location.hash = `#/?person=${b.dataset.claim}`;
      } catch (err) {
        showError(err);
      }
    };
  });
  $('#name-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    busy(btn, true, 'Saving...');
    try {
      await api.put('/api/me', formData(e.target));
      await loadSettings();
      toast('Saved.', 'success');
      render(app);
    } catch (err) {
      showError(err);
      busy(btn, false);
    }
  };
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    busy(btn, true, 'Saving...');
    try {
      await api.post('/api/me/password', formData(e.target));
      toast('Password changed.', 'success');
      e.target.reset();
    } catch (err) {
      showError(err);
    }
    busy(btn, false);
  };
  return null;
}

