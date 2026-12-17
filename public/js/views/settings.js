import { api, uploadWithProgress } from '../api.js';
import { state, loadSettings, me } from '../app.js';
import {
  html, setHTML, $, $$, formData, showError, toast, plural, invalidatePeople, avatar, icon, openModal, confirmDialog,
  personPicker, busy, money, readAllMessage,
} from '../ui.js';

const KIND_LABEL = { read_document: 'Reading papers', reading: 'Reading papers', research: 'Searching for records', chat: 'Family questions', chat_visitor: 'Visitor questions' };

function seen(when) {
  if (!when) return 'never signed in again';
  const d = new Date(`${when.replace(' ', 'T')}${when.includes('Z') ? '' : 'Z'}`);
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days < 1) return 'here today';
  if (days === 1) return 'here yesterday';
  if (days < 30) return `here ${days} days ago`;
  return `here ${d.toLocaleDateString()}`;
}

export async function render(app) {
  await loadSettings();
  const s = state.settings;
  const [ai, accounts] = await Promise.all([
    api.get('/api/ai/status').catch(() => ({ enabled: false })),
    api.get('/api/users').catch(() => ({ users: [], join_code: '' })),
  ]);
  const active = Object.values(ai.active || {}).reduce((n, x) => n + x.queued + x.running, 0);
  const usage = ai.usage || { spent_this_month: 0, budget: 0, by_kind: [], last_month: 0 };
  const memory = ai.memory || { papers: 0, reused: 0, saved: 0 };
  const budget = Number(usage.budget || 0);
  const pct = budget ? Math.min(100, Math.round((usage.spent_this_month / budget) * 100)) : 0;
  const joinLink = accounts.join_code ? `${location.origin}/#/join?code=${encodeURIComponent(accounts.join_code)}` : '';
  const choices = s.model_choices || [];
  const noteFor = (id) => choices.find((m) => m.id === id)?.note || '';
  const modelSelect = (name, current) => html`<select name="${name}" data-model-select>
    ${choices.map((m) => html`<option value="${m.id}" ${m.id === current ? 'selected' : ''}>${m.label}</option>`)}</select>
    <span class="hint" data-model-note>${noteFor(current)}</span>`;

  setHTML(app, html`
    <div class="page narrow settings-page">
      <div class="page-head"><h1>Settings</h1></div>

      <section class="card">
        <h2>Family accounts</h2>
        <p class="muted small">Family make their own account with a family code. Then they can add papers, put themselves on the tree, and add their side of the family.
          They can change people and papers they added. Editors can change everything.</p>
        ${accounts.join_code ? html`
          <div class="code-box"><strong>${accounts.join_code}</strong>
            <button class="btn btn-small" id="copy-link">${icon('link')} Copy invite link</button></div>
          <p class="small muted">Send the link to family in a text or email. It fills in the code for them.</p>
          <div class="action-row">
            <button class="btn btn-small" id="new-code">${icon('refresh')} Make a new code</button>
            <button class="btn btn-small btn-danger-ghost" id="code-off">Turn off joining</button>
          </div>`
          : html`<p><strong>Joining is turned off.</strong> Make a family code to let people join.</p>
            <button class="btn btn-clay" id="new-code">Make a family code</button>`}
        <h3 style="margin-top:20px">Accounts <span class="count">${accounts.users.length}</span></h3>
        ${accounts.users.length ? html`<div class="list">${accounts.users.map((u) => html`
          <button type="button" class="row user-row" data-user="${u.id}">
            ${avatar({ display_name: u.display_name }, 'sm')}
            <span class="row-text"><span class="row-title">${u.display_name}</span>
              <span class="row-sub">${u.username} · ${u.person_name ? `is ${u.person_name}` : 'not on the tree yet'} · ${seen(u.last_seen_at)}</span></span>
            <span class="row-end">${u.role === 'editor' ? html`<span class="pill pill-teal">Editor</span>` : ''}${icon('right')}</span>
          </button>`)}</div>` : html`<p class="muted small">Nobody has joined yet.</p>`}
      </section>

      <section class="card">
        <h2>AI helper</h2>
        ${ai.enabled ? html`
          <div class="stat-row">
            <div class="stat"><span class="muted small">Spent this month</span><b>${money(usage.spent_this_month)}</b>
              ${budget ? html`<div class="meter ${pct >= 80 ? 'warn' : ''}"><div style="width:${pct}%"></div></div>
                <span class="muted small">of your ${money(budget)} limit</span>` : html`<span class="muted small">No monthly limit set</span>`}</div>
            <div class="stat"><span class="muted small">Last month</span><b>${money(usage.last_month)}</b></div>
          </div>
          ${usage.by_kind?.length ? html`<p class="small muted">${usage.by_kind.map((k) => `${KIND_LABEL[k.kind] || k.kind}: ${money(k.cost)}`).join(' · ')}</p>` : ''}
          <p class="small muted">These are estimates worked out from what the AI used. Your real bill is on console.anthropic.com.</p>
          <form class="form" id="ai-form">
            <label>Monthly spending limit (dollars)
              <input name="ai_monthly_budget" type="number" min="0" step="1" inputmode="decimal" value="${s.ai_monthly_budget || ''}" placeholder="0 means no limit">
              <span class="hint">When the AI reaches this, it stops until the 1st of next month. Leave it at 0 for no limit.</span></label>
            <label>AI for reading papers${modelSelect('model_reading', s.model_reading)}</label>
            <label>AI for searching the web${modelSelect('model_research', s.model_research)}</label>
            <p class="hint" style="margin:-6px 0 14px">Cheaper choices make your credits go a lot further. The best one is worth it for hard handwriting.</p>
            <label class="check"><input type="checkbox" name="ai_for_members" ${s.ai_for_members ? 'checked' : ''}><span>Let family members use the AI
              <span class="hint">If this is off, only editors can have the AI read papers, search for records and answer questions.</span></span></label>
            <button class="btn btn-primary">Save AI settings</button>
          </form>
          <hr style="border:0;border-top:1px solid var(--line);margin:18px 0">
          <h3>What the AI remembers</h3>
          <p class="small muted">The AI saves everything it reads, so it never reads the same file twice. It only reads new uploads,
            even if the same file gets uploaded again. To have it read something again, open the paper and press Read again (editors only).</p>
          <div class="stat-row">
            <div class="stat"><span class="muted small">Papers read and saved</span><b>${memory.papers || 0}</b></div>
            <div class="stat"><span class="muted small">Repeat reads it skipped</span><b>${memory.reused || 0}</b>
              ${memory.saved >= 0.01 ? html`<span class="muted small">saved about ${money(memory.saved)}</span>` : ''}</div>
          </div>
          ${active ? html`<p><span class="spinner"></span> Working on ${plural(active, 'task')} right now.</p>` : ''}
          ${ai.unread_documents ? html`<p>${plural(ai.unread_documents, 'item has', 'items have')} not been read yet.</p>
            <button class="btn btn-small" id="read-all">${icon('sparkle')} Have the AI read them all</button>` : html`<p class="muted small">Every paper has been read. New uploads get read when they come in.</p>`}`
          : html`<p>The AI is turned off. To turn it on, make an API key at <a href="https://console.anthropic.com" target="_blank" rel="noopener">console.anthropic.com</a>,
              then in Render open this site, go to Environment, and add <code>ANTHROPIC_API_KEY</code> with your key. The site restarts by itself.</p>`}
      </section>

      <section class="card">
        <h2>Website</h2>
        <form class="form" id="site-form">
          <label>Name of the site<input name="site_title" value="${s.site_title}"></label>
          <label>Welcome message<textarea name="site_intro" rows="3" placeholder="A few words shown when the tree is empty, like who started this archive and why.">${s.site_intro || ''}</textarea></label>
          <button class="btn btn-primary">Save</button>
        </form>
        <p class="muted small" style="margin-top:12px">${plural(s.counts.people, 'person', 'people')} and ${plural(s.counts.documents, 'item')} in the archive.
          To pick who the tree starts on, open their page and tap "Make home".</p>
      </section>

      <section class="card">
        <h2>Bring in a family tree file</h2>
        <p class="muted small">If a relative has a tree on Ancestry, FamilySearch or MyHeritage, export it as a GEDCOM (.ged) file and add it here.
          Everyone in the file is added as new people, so it is best done once, near the start.</p>
        <form class="form" id="ged-form">
          <input type="file" name="file" accept=".ged,.gedcom,text/plain" required>
          <button class="btn" style="margin-top:10px">Import</button>
        </form>
        <p style="margin-top:12px"><a href="/api/export/family.ged">${icon('download')} Download the tree as a GEDCOM file</a></p>
      </section>

      <section class="card">
        <h2>Backup</h2>
        <p class="small">Download everything (the tree, every file, everything typed out, all notes) as one zip file. Do it now and then and keep a copy somewhere safe.</p>
        <a class="btn" href="/api/export/backup.zip">${icon('download')} Download full backup</a>
      </section>

      <section class="card">
        <h2>Who can see what</h2>
        <ul class="plain-list small">
          <li>${s.site_password_on
            ? html`The site is private. Visitors need the <strong>SITE_PASSWORD</strong> or a family account to look at anything.`
            : html`Anyone with the link can look at the tree and papers. To make the whole site private, add a <strong>SITE_PASSWORD</strong> in Render.`}</li>
          <li>People marked "Still living" only show their name to visitors. Family who are signed in see everything.</li>
          <li>Papers marked "Private" only show to signed in family.</li>
          <li>The <strong>EDIT_PASSWORD</strong> in Render still works as a shared editor login, and as a family code that makes an editor account.</li>
        </ul>
      </section>
    </div>`);

  const reload = () => render(app);

  $('#site-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/api/settings', formData(e.target));
      await loadSettings();
      toast('Saved.', 'success');
    } catch (err) {
      showError(err);
    }
  };
  const aiForm = $('#ai-form');
  $$('[data-model-select]').forEach((sel) => {
    sel.onchange = () => {
      sel.parentElement.querySelector('[data-model-note]').textContent = noteFor(sel.value);
    };
  });
  if (aiForm) {
    aiForm.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', aiForm);
      busy(btn, true, 'Saving...');
      try {
        await api.put('/api/settings', formData(aiForm));
        await loadSettings();
        toast('AI settings saved.', 'success');
        reload();
      } catch (err) {
        showError(err);
        busy(btn, false);
      }
    };
  }
  $('#ged-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    if (btn?.disabled) return;
    const fd = new FormData(e.target);
    busy(btn, true, 'Bringing them in...');
    try {
      const r = await uploadWithProgress('/api/import/gedcom', fd);
      invalidatePeople();
      sessionStorage.removeItem('tree-main');
      await loadSettings();
      toast(`Added ${plural(r.people, 'person', 'people')} from the file.`, 'success', 6000);
      reload();
    } catch (err) {
      showError(err);
      busy(btn, false);
    }
  };
  const readAll = $('#read-all');
  if (readAll) {
    readAll.onclick = async () => {
      try {
        const r = await api.post('/api/ai/read-all');
        toast(readAllMessage(r), 'success', 7000);
        readAll.disabled = true;
      } catch (err) {
        showError(err);
      }
    };
  }

  const copy = $('#copy-link');
  if (copy) {
    copy.onclick = async () => {
      try {
        if (navigator.share && window.matchMedia('(hover: none)').matches) {
          await navigator.share({ title: s.site_title, text: `Join our family archive. The family code is ${accounts.join_code}`, url: joinLink });
          return;
        }
        await navigator.clipboard.writeText(joinLink);
        toast('Invite link copied.', 'success');
      } catch (err) {
        if (err?.name !== 'AbortError') prompt('Copy this link:', joinLink);
      }
    };
  }
  $('#new-code').onclick = async () => {
    if (accounts.join_code && !(await confirmDialog('Make a new code? The old one will stop working, but everyone who already joined stays signed up.', { okText: 'Make a new code' }))) return;
    try {
      await api.post('/api/users/join-code');
      reload();
    } catch (err) {
      showError(err);
    }
  };
  const off = $('#code-off');
  if (off) {
    off.onclick = async () => {
      if (!(await confirmDialog('Turn off joining? Nobody new can sign up until you make a new code. People who already joined can still sign in.', { okText: 'Turn it off' }))) return;
      try {
        await api.post('/api/users/join-code', { action: 'off' });
        reload();
      } catch (err) {
        showError(err);
      }
    };
  }
  $$('[data-user]').forEach((b) => {
    b.onclick = () => manageUser(accounts.users.find((u) => u.id === Number(b.dataset.user)), reload);
  });
}

function manageUser(u, reload) {
  const self = me()?.id === u.id;
  openModal({
    title: u.display_name,
    body: html`
      <p class="muted small">Signs in as <strong>${u.username}</strong>. ${u.person_name ? html`On the tree as <strong>${u.person_name}</strong>.` : 'Not on the tree yet.'}</p>
      <fieldset><legend>What they can do</legend><div class="seg">
        <label><input type="radio" name="role" value="member" ${u.role !== 'editor' ? 'checked' : ''} ${self ? 'disabled' : ''}><span>Family member</span></label>
        <label><input type="radio" name="role" value="editor" ${u.role === 'editor' ? 'checked' : ''} ${self ? 'disabled' : ''}><span>Editor</span></label>
      </div><span class="hint">Members change what they added. Editors can change anything and see Settings.</span></fieldset>
      <label class="field">Who they are on the tree<div id="link-picker"></div>
        <span class="hint">Pick the right person if they linked themselves to the wrong one.</span></label>
      <div class="action-row" style="margin-bottom:6px">
        ${u.person_id ? html`<button class="btn btn-small" id="unlink-user">Unlink from ${u.person_name}</button>` : ''}
        <button class="btn btn-small" id="reset-pw">New password</button>
        ${!self ? html`<button class="btn btn-small btn-danger-ghost" id="remove-user">${icon('trash')} Remove account</button>` : ''}
      </div>
      <div id="pw-out"></div>`,
    onMount(el, close) {
      const done = () => {
        close();
        reload();
      };
      $$('input[name=role]', el).forEach((r) => {
        r.onchange = async () => {
          try {
            await api.put(`/api/users/${u.id}`, { role: r.value });
            toast('Saved.', 'success');
            u.role = r.value;
          } catch (err) {
            showError(err);
          }
        };
      });
      personPicker($('#link-picker', el), {
        placeholder: u.person_name || 'Type a name...',
        onPick: async (id) => {
          try {
            await api.put(`/api/users/${u.id}`, { person_id: id });
            invalidatePeople();
            toast('Linked.', 'success');
            done();
          } catch (err) {
            showError(err);
          }
        },
      });
      const unlink = $('#unlink-user', el);
      if (unlink) {
        unlink.onclick = async () => {
          try {
            await api.put(`/api/users/${u.id}`, { person_id: null });
            done();
          } catch (err) {
            showError(err);
          }
        };
      }
      $('#reset-pw', el).onclick = async () => {
        if (!(await confirmDialog(`Make a new password for ${u.display_name}? Their old one stops working and they get signed out.`, { okText: 'Make one' }))) return;
        try {
          const { password } = await api.post(`/api/users/${u.id}/reset-password`);
          setHTML($('#pw-out', el), html`<div class="code-box"><strong>${password}</strong></div>
            <p class="small">Give this to ${u.display_name}. They sign in as <strong>${u.username}</strong> with it, and can change it on their page.</p>`);
        } catch (err) {
          showError(err);
        }
      };
      const remove = $('#remove-user', el);
      if (remove) {
        remove.onclick = async () => {
          if (!(await confirmDialog(`Remove ${u.display_name}'s account? They can no longer sign in. Anyone and anything they added stays.`, { okText: 'Remove', danger: true }))) return;
          try {
            await api.del(`/api/users/${u.id}`);
            done();
          } catch (err) {
            showError(err);
          }
        };
      }
    },
  });
}
