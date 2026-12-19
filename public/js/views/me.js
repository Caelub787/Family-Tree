import { api } from '../api.js';
import { state, isEditor, loadSettings, signOut } from '../app.js';
import {
  html, setHTML, $, $$, avatar, showError, toast, busy, confirmDialog, formData, icon, personRow, invalidatePeople, getPeopleList,
} from '../ui.js';
import { parseDate, MONTHS } from '../datefield.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Birthdays of living family in the next few weeks, soonest first.
export function birthdaysSoon(people, { days = 45, today = new Date() } = {}) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const out = [];
  for (const p of people) {
    if (!p.living || !p.birth_date) continue;
    const d = parseDate(p.birth_date);
    if (!d || d.odd || d.range || d.about || d.month == null || !d.day) continue;
    let next = new Date(start.getFullYear(), d.month, d.day);
    if (next < start) next = new Date(start.getFullYear() + 1, d.month, d.day);
    const away = Math.round((next - start) / 864e5);
    if (away > days) continue;
    out.push({ p, next, away, age: d.year ? next.getFullYear() - d.year : null });
  }
  return out.sort((a, b) => a.away - b.away || a.p.display_name.localeCompare(b.p.display_name)).slice(0, 6);
}

function birthdayLine({ next, away, age }, mine) {
  const known = age && age > 0 && age < 120;
  const turns = mine ? (known ? `You turn ${age}` : 'Your birthday') : known ? `Turns ${age}` : 'Birthday';
  const when = away === 0 ? 'today' : away === 1 ? 'tomorrow'
    : away < 7 ? `on ${DAYS[next.getDay()]}` : `on ${MONTHS[next.getMonth()]} ${next.getDate()}`;
  return `${turns} ${when}`;
}

function birthdaysHtml(list, meId) {
  if (!list.length) return '';
  return html`<div class="section">
    <div class="section-head"><h2>${icon('cake')} Birthdays coming up</h2></div>
    <div class="list bday-list">${list.map((b) => personRow(b.p.id === meId ? { ...b.p, is_me: true } : b.p, {
      sub: birthdayLine(b, b.p.id === meId),
      end: html`<span class="bday-when ${b.away === 0 ? 'is-today' : ''}">${b.away === 0 ? 'Today' : b.away === 1 ? 'Tomorrow' : `${b.away} days`}</span>`,
    }))}</div>
  </div>`;
}
import { editPersonModal } from '../forms.js';
import { appCard } from '../install.js';

export async function render(app) {
  const data = await api.get('/api/me');
  const user = data.user;

  if (!user) {
    // Came in with the family code or the editor password, so there's no
    // personal account. Who they are is who they picked after the code.
    const as = state.settings.as_person;
    const editor = isEditor();
    const people = await getPeopleList().catch(() => []);
    const mine = as ? people.find((p) => p.id === as.id) : null;
    const first = as ? as.name.split(' ')[0] : '';
    setHTML(app, html`
      <div class="page narrow">
        <div class="me-hero">${avatar(mine || { display_name: as?.name || (editor ? 'Editor' : 'Family') }, 'lg')}
          <div><h1>${first ? `Hi, ${first}` : editor ? 'Family editor' : 'Welcome'}</h1>
            <div class="muted">${editor ? 'Came in with the editor password, so you can change things' : 'Came in with the family code, so you can look at everything'}</div></div></div>

        ${as ? html`
          <div class="section-head"><h2>You on the tree</h2></div>
          <div class="list">${personRow({ ...(mine || { id: as.id, display_name: as.name }), is_me: true }, { sub: mine?.life_span || 'Tap to see your page' })}</div>
          <div class="action-row" style="margin-top:10px">
            <a class="btn btn-small btn-primary" href="#/?person=${as.id}">${icon('tree')} Show me in the tree</a>
            <a class="btn btn-small" href="#/whoami">Not you? Pick someone else</a>
          </div>`
        : html`<div class="cta-card">
            <h2>Who are you?</h2>
            <p>Find yourself on the tree, and everyone will show how they're related to you, like "your grandma".</p>
            <a class="btn btn-big" href="#/whoami">${icon('search')} Find myself</a>
          </div>`}

        ${birthdaysHtml(birthdaysSoon(people), as?.id)}
        ${appCard()}
        <div class="section">
          <div class="list">
            ${editor ? html`<a class="row" href="#/history"><span class="row-text"><span class="row-title">Change history</span><span class="row-sub">See every change and undo mistakes</span></span><span class="row-end">${icon('refresh')}</span></a>
            <a class="row" href="#/settings"><span class="row-text"><span class="row-title">Settings</span><span class="row-sub">Family code, who to text for help, AI, backups</span></span><span class="row-end">${icon('settings')}</span></a>
            <a class="row" href="#/signup"><span class="row-text"><span class="row-title">Make my own sign in</span><span class="row-sub">A name and password just for you. Use the editor password as the code and you stay an editor.</span></span><span class="row-end">${icon('right')}</span></a>` : ''}
            <button class="row" id="sign-out"><span class="row-text"><span class="row-title">Sign out</span></span><span class="row-end">${icon('logout')}</span></button>
          </div>
        </div>
      </div>`);
    $('#sign-out').onclick = signOut;
    return;
  }

  const person = data.person;
  const people = await getPeopleList().catch(() => []);
  const first = String(user.display_name || '').trim().split(/\s+/)[0] || 'there';
  setHTML(app, html`
    <div class="page narrow">
      <div class="me-hero">
        ${avatar(person || { display_name: user.display_name }, 'lg')}
        <div>
          <h1>Hi, ${first}</h1>
          <div class="muted">${user.display_name !== first ? html`${user.display_name} · ` : ''}${user.role === 'editor' ? 'Family editor' : 'Family member'}</div>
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
        <p class="small muted">Not you? <button class="link-btn" id="unclaim">Unlink me from ${person.display_name}</button></p>
        ${birthdaysHtml(birthdaysSoon(people), person.id)}`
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
          }))}</div>` : ''}
        ${birthdaysHtml(birthdaysSoon(people))}`}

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

