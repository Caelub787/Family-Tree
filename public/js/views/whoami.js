// "Who are you?" Right after coming in with the family code or the editor
// password. Picking yourself makes the labels read "your grandma", and
// whatever you change shows your name in the history.
import { api } from '../api.js';
import { state, loadSettings, go, me, canChange, helpContact } from '../app.js';
import { html, setHTML, $, showError, getPeopleList, invalidatePeople, nameMatch, personRow, toast, icon } from '../ui.js';
import { smsHref } from '../help.js';

export async function render(app) {
  if (me()) {
    // Family accounts already know who they are.
    go('#/me');
    return;
  }
  const people = await getPeopleList();
  const current = state.settings.as_person?.id || null;
  // Living people first: that's almost always who's looking.
  const ordered = [...people].sort((a, b) => (b.living ? 1 : 0) - (a.living ? 1 : 0));
  let search = '';

  setHTML(app, html`
    <div class="page narrow whoami-page">
      <div class="page-head"><h1>Who are you?</h1></div>
      <p class="page-sub">Find yourself on the tree. Then everyone shows how they're related to you, like "your grandma".</p>
      <div class="search-bar">${icon('search')}<input type="search" id="who-search" placeholder="Type your name" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="search"></div>
      <div class="list" id="who-list"></div>
      <div class="whoami-foot">
        <button type="button" class="btn" id="not-here">${icon('userPlus')} I'm not on the tree yet</button>
        <button type="button" class="link-btn" id="skip">${current ? 'Keep it as it is' : 'Skip for now'}</button>
      </div>
    </div>`);

  const drawList = () => {
    const list = search ? ordered.filter((p) => nameMatch(p, search) > 0)
      .sort((a, b) => nameMatch(b, search) - nameMatch(a, search)) : ordered;
    const shown = list.slice(0, 80);
    setHTML($('#who-list'), shown.length ? shown.map((p) => personRow({ ...p, is_me: p.id === current, relationship: '' }, {
      tag: 'button',
      attrs: `data-pick="${p.id}"`,
      sub: p.life_span || '',
    })) : html`<p class="muted small empty-note">Nobody by that name. Try your first name, or a married or maiden name.</p>`);
  };
  drawList();
  $('#who-search').oninput = (e) => {
    search = e.target.value;
    drawList();
  };

  const finish = () => {
    const back = sessionStorage.getItem('after-login');
    sessionStorage.removeItem('after-login');
    sessionStorage.removeItem('tree-main');
    go(back && !/^#\/(login|join|signup|whoami)/.test(back) ? back : '#/');
  };

  const pick = async (id) => {
    try {
      await api.post('/api/me/as', { person_id: id });
      invalidatePeople();
      await loadSettings();
      const first = (state.settings.as_person?.name || '').split(' ')[0];
      toast(first ? `Welcome, ${first}!` : 'Welcome!', 'success');
      finish();
    } catch (err) {
      showError(err);
    }
  };

  $('#who-list').onclick = (e) => {
    const row = e.target.closest('[data-pick]');
    if (row) pick(Number(row.dataset.pick));
  };
  $('#skip').onclick = finish;
  $('#not-here').onclick = async () => {
    if (canChange()) {
      const { editPersonModal } = await import('../forms.js');
      editPersonModal(null, { onSaved: (id) => pick(id) });
      return;
    }
    const help = helpContact();
    const { openModal } = await import('../ui.js');
    openModal({
      title: "Not on the tree yet?",
      body: help ? html`<p>Text ${help.name || 'us'} and they'll add you. You can still look around in the meantime.</p>
          <a class="btn btn-primary btn-big btn-block" href="${smsHref(help.phone, "Hi! I'm not on the family tree yet. Can you add me?")}">${icon('message')} Text ${help.name || 'them'}</a>`
        : html`<p>Ask whoever sent you the link to add you. You can still look around in the meantime.</p>`,
    });
  };
}
