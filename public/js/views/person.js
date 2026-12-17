import { api, watchJob } from '../api.js';
import { isEditor, isFamily, canUseAI, loadSettings, me } from '../app.js';
import {
  html, setHTML, $, $$, avatar, docCard, renderRichText, showError, toast, confirmDialog,
  openModal, invalidatePeople, plural, icon, cap,
} from '../ui.js';
import { editPersonModal, addRelativeModal, editPartnershipModal } from '../forms.js';

let stopWatching = null;

const KIND_WORD = { married: 'Married', partner: 'Partners', divorced: 'Divorced', engaged: 'Engaged' };

export async function render(app, { params, query }) {
  const id = Number(params[0]);
  const detail = await api.get(`/api/people/${id}`);
  const p = detail.person;
  const editor = isEditor();
  const family = isFamily();
  const user = me();
  const canClaim = !!user && !user.person_id && p.living && !detail.account_name;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : '');

  const relGroup = (label, list, relation) => (list.length ? html`
    <div class="fam-group">
      <h3>${label}</h3>
      ${list.map((r) => html`
        <a class="mini-rel" href="#/person/${r.id}">
          ${avatar(r, 'sm')}
          <span class="row-text"><span class="row-title">${r.display_name}</span>
            <span class="row-sub">${r.relationship === 'you' ? 'You' : [cap(r.relationship), r.life_span].filter(Boolean).join(' · ')}</span></span>
        </a>
        ${relation === 'spouse' && (r.union_date || r.union_place || r.kind !== 'married')
          ? html`<div class="fam-note">${KIND_WORD[r.kind] || 'Married'}${r.union_date ? ` ${r.union_date}` : ''}${r.union_place ? `, ${r.union_place}` : ''}</div>` : ''}
        ${detail.can_edit && relation ? html`<div class="fam-tools">
          ${relation === 'spouse' ? html`<button class="link-btn" data-partner="${r.partnership_id}">Marriage details</button>` : ''}
          <button class="link-btn danger" data-unlink="${relation}" data-other="${r.id}">Remove link</button></div>` : ''}`)}
    </div>` : '');

  const leads = detail.leads;
  const imageDocs = detail.documents.filter((d) => d.is_image && d.thumb_url);
  const hasFacts = p.birth_date || p.birth_place || p.death_date || p.death_place || p.burial_place || p.occupation;
  const hasFamily = detail.parents.length + detail.partners.length + detail.children.length + detail.siblings.length > 0;
  const showLeads = leads.length || (canUseAI() && !p.living);

  setHTML(app, html`
    <div class="page person-page">
      <div class="hero">
        ${avatar(p, 'xl')}
        <div class="hero-main">
          <h1>${p.full_name}</h1>
          <div class="hero-sub">${p.life_span}${p.nickname ? html` · "${p.nickname}"` : ''}</div>
          <div class="hero-pills">
            ${detail.is_me ? html`<span class="pill pill-green">This is you</span>` : detail.relationship ? html`<span class="pill">Your ${detail.relationship}</span>` : ''}
            ${detail.account_name && !detail.is_me ? html`<span class="pill pill-green">${icon('check')} On the site</span>` : ''}
          </div>
          ${detail.added_by ? html`<div class="muted small">Added by ${detail.added_by}</div>` : ''}
          <div class="action-row">
            <a class="btn btn-small" href="#/?person=${p.id}">${icon('tree')} In the tree</a>
            ${canClaim ? html`<button class="btn btn-small btn-clay" data-act="claim">${icon('user')} This is me</button>` : ''}
            ${detail.can_edit ? html`<button class="btn btn-small" data-act="edit">${icon('edit')} Edit</button>` : ''}
            ${family ? html`<button class="btn btn-small" data-act="relative">${icon('plus')} Add relative</button>` : ''}
            ${family ? html`<a class="btn btn-small" href="#/upload?person=${p.id}">${icon('camera')} Add papers</a>` : ''}
            ${detail.can_edit && imageDocs.length ? html`<button class="btn btn-small" data-act="photo">${icon('photo')} Photo</button>` : ''}
            ${editor ? html`<button class="btn btn-small" data-act="home" title="The tree opens on this person">${icon('home')} Make home</button>` : ''}
            ${detail.can_delete ? html`<button class="btn btn-small btn-danger-ghost" data-act="delete">${icon('trash')} Delete</button>` : ''}
          </div>
        </div>
      </div>

      ${p.details_hidden ? html`<div class="notice">This person is living, so their details are only shown to signed in family.</div>` : ''}

      <div class="person-grid">
        <div>
          ${hasFacts ? html`<section class="card">
            <h2>Life</h2>
            <dl class="facts">
              ${fact('Born', p.birth_date)}
              ${fact('Birth place', p.birth_place)}
              ${fact('Died', p.death_date)}
              ${fact('Death place', p.death_place)}
              ${fact('Buried', p.burial_place)}
              ${fact('Work', p.occupation)}
            </dl>
          </section>` : ''}
          <section class="card">
            <h2>Family</h2>
            ${hasFamily ? html`
              ${relGroup('Parents', detail.parents, 'parent')}
              ${relGroup(detail.partners.length > 1 ? 'Partners' : 'Partner', detail.partners, 'spouse')}
              ${relGroup('Children', detail.children, 'child')}
              ${relGroup('Brothers and sisters', detail.siblings, null)}`
              : html`<p class="muted small">No family linked yet.</p>`}
          </section>
        </div>
        <div>
          ${p.bio ? html`<section class="card"><h2>Their story</h2><div class="prose">${renderRichText(p.bio)}</div></section>` : ''}
          <section class="${p.bio ? 'section' : ''}">
            <div class="section-head">
              <h2>Papers and photos <span class="count">${detail.documents.length}</span></h2>
            </div>
            ${detail.documents.length
              ? html`<div class="doc-grid">${detail.documents.map((d) => docCard(d, { showPeople: false }))}</div>`
              : html`<div class="card-flat empty">Nothing is linked to ${p.display_name} yet.
                  ${family ? html`<div style="margin-top:10px"><a class="btn btn-clay" href="#/upload?person=${p.id}">${icon('camera')} Add papers or photos</a></div>` : ''}</div>`}
          </section>
        </div>
      </div>

      ${showLeads ? html`<section class="section" id="leads">
        <div class="section-head">
          <h2>Found online <span class="count">${leads.filter((l) => l.status !== 'dismissed').length}</span></h2>
        </div>
        ${canUseAI() && !p.living ? html`<button class="btn btn-primary btn-block" id="research-btn" style="margin-bottom:12px">${icon('globe')} Search the web for records about ${p.first_name || p.display_name}</button>` : ''}
        <p class="muted small">The AI searches the web for records like obituaries, graves and census pages. These are possible matches, not proven facts.
          ${editor ? 'Tap "Keep" on the good ones so everyone can see them, and "Not them" on wrong matches.' : ''}</p>
        <div id="research-status"></div>
        <div id="leads-list">${leadsList(leads, editor)}</div>
      </section>` : ''}
    </div>`);

  wire(app, detail);
  const lastReport = detail.last_research;
  if (canUseAI() && lastReport?.status === 'running') followResearch(lastReport.id, p);
  else if (canUseAI() && lastReport?.status === 'done' && lastReport.result?.report) showReport(lastReport.result.report, lastReport.created_at);
  if (query.get('research') === '1' && !p.living && canUseAI()) {
    history.replaceState(null, '', `#/person/${p.id}`);
    $('#leads')?.scrollIntoView({ behavior: 'smooth' });
    startResearch(p);
  }
  if (location.hash.endsWith('#leads')) $('#leads')?.scrollIntoView();
  return () => stopWatching?.();
}

function leadsList(leads, editor) {
  const visible = leads;
  if (!visible.length) return html`<p class="muted small">Nothing yet.</p>`;
  return visible.map((l) => html`
    <div class="lead lead-${l.status}">
      <div class="lead-top">
        <a href="${/^https?:\/\//.test(l.url) ? l.url : '#'}" target="_blank" rel="noopener noreferrer" class="lead-title">${l.title || l.url}</a>
      </div>
      <div class="lead-top" style="margin-top:4px">
        <span class="badge badge-${l.confidence}">${l.confidence} match</span>
        ${l.status === 'saved' ? html`<span class="badge badge-saved">Kept</span>` : ''}
        ${l.status === 'dismissed' ? html`<span class="badge">Not them</span>` : ''}
        <span class="muted small">${[l.source, l.record_type].filter(Boolean).join(' · ')}</span>
      </div>
      ${l.summary ? html`<p>${l.summary}</p>` : ''}
      ${l.why ? html`<p class="small"><strong>Why it may match:</strong> ${l.why}</p>` : ''}
      ${editor ? html`<div class="lead-actions">
        ${l.status !== 'saved' ? html`<button class="btn btn-small" data-lead="${l.id}" data-status="saved">${icon('check')} Keep</button>` : ''}
        ${l.status !== 'dismissed' ? html`<button class="btn btn-small" data-lead="${l.id}" data-status="dismissed">Not them</button>` : ''}
        ${l.status !== 'new' ? html`<button class="link-btn" data-lead="${l.id}" data-status="new">Undo</button>` : ''}
      </div>` : ''}
    </div>`);
}

function rerender() {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function wire(app, detail) {
  const p = detail.person;
  const on = (sel, fn) => {
    const el = $(sel, app);
    if (el) el.onclick = fn;
  };
  on('[data-act=edit]', () => editPersonModal(p, { onSaved: rerender }));
  on('[data-act=relative]', () => addRelativeModal(detail, { onSaved: rerender }));
  on('[data-act=claim]', async () => {
    const ok = await confirmDialog(`Link your account to ${p.full_name}? The tree will then show how everyone is related to you.`, { okText: 'Yes, this is me', title: 'Is this you?' });
    if (!ok) return;
    try {
      await api.post('/api/me/claim', { person_id: p.id });
      await loadSettings();
      invalidatePeople();
      toast('Welcome! You are on the tree now.', 'success');
      rerender();
    } catch (err) {
      showError(err);
    }
  });
  on('[data-act=home]', async () => {
    try {
      await api.put('/api/settings', { root_person_id: p.id });
      sessionStorage.removeItem('tree-main');
      await loadSettings();
      toast(`The tree will now start on ${p.display_name}.`, 'success');
    } catch (err) {
      showError(err);
    }
  });
  on('[data-act=delete]', async () => {
    const ok = await confirmDialog(`Delete ${p.full_name} from the tree? Their papers stay in the archive, but their family links are removed.`, { okText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.del(`/api/people/${p.id}`);
      invalidatePeople();
      sessionStorage.removeItem('tree-main');
      toast('Deleted.', 'success');
      location.hash = '#/people';
    } catch (err) {
      showError(err);
    }
  });
  on('[data-act=photo]', () => {
    const images = detail.documents.filter((d) => d.is_image && d.thumb_url);
    openModal({
      title: 'Pick a photo for their card',
      wide: true,
      body: html`<div class="photo-choices">${images.map((d) => html`<button class="photo-choice" data-doc="${d.id}" title="${d.title}"><img src="${d.thumb_url}" alt="${d.title}"></button>`)}</div>
        ${p.photo_url ? html`<button class="btn btn-block" data-doc="">Remove the photo</button>` : ''}`,
      onMount(el, close) {
        $$('[data-doc]', el).forEach((b) => {
          b.onclick = async () => {
            try {
              await api.put(`/api/people/${p.id}`, { photo_doc_id: b.dataset.doc ? Number(b.dataset.doc) : null });
              close();
              rerender();
            } catch (err) {
              showError(err);
            }
          };
        });
      },
    });
  });
  $$('[data-unlink]', app).forEach((b) => {
    b.onclick = async () => {
      const ok = await confirmDialog('Remove this family link? Both people stay on the tree.', { okText: 'Remove link' });
      if (!ok) return;
      try {
        await api.del(`/api/people/${p.id}/relations`, { relation: b.dataset.unlink, other_id: Number(b.dataset.other) });
        rerender();
      } catch (err) {
        showError(err);
      }
    };
  });
  $$('[data-partner]', app).forEach((b) => {
    b.onclick = () => {
      const partner = detail.partners.find((x) => x.partnership_id === Number(b.dataset.partner));
      editPartnershipModal(partner, { onSaved: rerender });
    };
  });
  $('#leads-list', app)?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-lead]');
    if (!b) return;
    try {
      await api.put(`/api/leads/${b.dataset.lead}`, { status: b.dataset.status });
      const fresh = await api.get(`/api/people/${p.id}`);
      setHTML($('#leads-list'), leadsList(fresh.leads, true));
    } catch (err) {
      showError(err);
    }
  });
  on('#research-btn', () => startResearch(p));
}

async function startResearch(p) {
  try {
    const { job_id: jobId } = await api.post(`/api/people/${p.id}/research`);
    followResearch(jobId, p);
  } catch (err) {
    showError(err);
  }
}

function followResearch(jobId, p) {
  const box = $('#research-status');
  const btn = $('#research-btn');
  if (!box) return;
  if (btn) btn.disabled = true;
  const controller = new AbortController();
  stopWatching = () => controller.abort();
  const draw = (job) => {
    if (!$('#research-status')) return;
    const steps = job.progress.slice(-6);
    setHTML(box, html`<div class="ai-progress">
      <div class="ai-progress-head"><span class="spinner"></span> <span>Searching for records about ${p.display_name}. This takes a minute or three. You can leave this page and it keeps going.</span></div>
      <ul>${steps.map((s) => html`<li>${s.text}</li>`)}</ul></div>`);
  };
  watchJob(jobId, draw, { interval: 2500, signal: controller.signal })
    .then(async (job) => {
      if (!job || !$('#research-status')) return;
      if (btn) btn.disabled = false;
      if (job.status === 'error') {
        setHTML(box, html`<div class="notice notice-error">${job.error}</div>`);
        return;
      }
      showReport(job.result?.report, job.updated_at);
      const fresh = await api.get(`/api/people/${p.id}`);
      setHTML($('#leads-list'), leadsList(fresh.leads, isEditor()));
      const n = job.result?.saved?.length || 0;
      toast(n ? `Found ${plural(n, 'possible record')}.` : 'The search finished. Nothing new this time.', 'success');
    })
    .catch(showError);
}

function showReport(report, when) {
  const box = $('#research-status');
  if (!box || !report) return;
  setHTML(box, html`<div class="ai-report">
    <div class="eyebrow">AI search notes${when ? `, ${new Date(`${when.replace(' ', 'T')}${when.includes('Z') ? '' : 'Z'}`).toLocaleDateString()}` : ''}</div>
    ${renderRichText(report)}</div>`);
}
