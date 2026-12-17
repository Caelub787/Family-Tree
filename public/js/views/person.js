import { api, watchJob } from '../api.js';
import { isEditor, canChat, loadSettings } from '../app.js';
import {
  html, setHTML, $, $$, avatar, personChip, docCard, renderRichText, showError, toast, confirmDialog,
  openModal, invalidatePeople, plural,
} from '../ui.js';
import { editPersonModal, addRelativeModal, editPartnershipModal } from '../forms.js';

let stopWatching = null;

export async function render(app, { params, query }) {
  const id = Number(params[0]);
  const detail = await api.get(`/api/people/${id}`);
  const p = detail.person;
  const editor = isEditor();
  const fact = (label, value) => (value ? html`<tr><th>${label}</th><td>${value}</td></tr>` : '');
  const relList = (label, list, relation) => html`
    <div class="rel-col">
      <h3>${label}</h3>
      ${list.length ? list.map((r) => html`
        <div class="rel-item">
          ${personChip(r)}
          ${relation === 'spouse' && (r.union_date || r.union_place || r.kind !== 'married')
            ? html`<div class="muted small rel-note">${r.kind === 'married' ? 'Married' : r.kind.charAt(0).toUpperCase() + r.kind.slice(1)}${r.union_date ? ` ${r.union_date}` : ''}${r.union_place ? `, ${r.union_place}` : ''}</div>` : ''}
          ${editor && relation ? html`<div class="rel-tools">
            ${relation === 'spouse' ? html`<button class="link-btn" data-partner="${r.partnership_id}">Marriage details</button>` : ''}
            <button class="link-btn danger" data-unlink="${relation}" data-other="${r.id}">Remove link</button></div>` : ''}
        </div>`) : html`<p class="muted small">None listed</p>`}
    </div>`;

  const leads = detail.leads;
  const imageDocs = detail.documents.filter((d) => d.is_image && d.thumb_url);

  setHTML(app, html`
    <div class="page person-page">
      <div class="person-hero">
        ${avatar(p, 'xl')}
        <div class="person-hero-text">
          <h1>${p.full_name}</h1>
          <div class="hero-sub">${p.life_span}${p.nickname ? html` · known as "${p.nickname}"` : ''}</div>
          <div class="hero-actions">
            <a class="btn btn-small" href="#/?person=${p.id}">Show in tree</a>
            ${editor ? html`
              <button class="btn btn-small" data-act="edit">Edit details</button>
              <button class="btn btn-small" data-act="relative">Add relative</button>
              ${imageDocs.length ? html`<button class="btn btn-small" data-act="photo">Choose photo</button>` : ''}
              <button class="btn btn-small" data-act="home" title="The tree opens on this person">Make home person</button>
              <button class="btn btn-small btn-danger-ghost" data-act="delete">Delete</button>` : ''}
          </div>
        </div>
      </div>

      ${p.details_hidden ? html`<div class="notice">This person is living, so their details are only shown to signed in family members.</div>` : ''}

      <div class="person-grid">
        <section class="card-box">
          <h2>Life facts</h2>
          <table class="fact-table">
            ${fact('Full name', p.full_name)}
            ${fact('Born', p.birth_date)}
            ${fact('Birth place', p.birth_place)}
            ${fact('Died', p.death_date)}
            ${fact('Death place', p.death_place)}
            ${fact('Buried', p.burial_place)}
            ${fact('Occupation', p.occupation)}
            ${fact('Sex', { M: 'Male', F: 'Female' }[p.sex])}
          </table>
          ${!p.details_hidden && !p.birth_date && !p.death_date && !p.birth_place ? html`<p class="muted small">No dates or places yet.</p>` : ''}
        </section>
        <section class="card-box family-box">
          <h2>Family</h2>
          <div class="rel-cols">
            ${relList('Parents', detail.parents, 'parent')}
            ${relList(detail.partners.length > 1 ? 'Partners' : 'Partner', detail.partners, 'spouse')}
            ${relList('Children', detail.children, 'child')}
            ${relList('Brothers and sisters', detail.siblings, null)}
          </div>
        </section>
      </div>

      ${p.bio ? html`<section class="card-box"><h2>Life story</h2><div class="prose">${renderRichText(p.bio)}</div></section>` : ''}

      <section class="section">
        <div class="section-head">
          <h2>Documents and photos <span class="count">${detail.documents.length}</span></h2>
          ${editor ? html`<a class="btn btn-small" href="#/upload?person=${p.id}">Upload for ${p.first_name || p.display_name}</a>` : ''}
        </div>
        ${detail.documents.length
          ? html`<div class="doc-grid">${detail.documents.map((d) => docCard(d, { showPeople: true }))}</div>`
          : html`<p class="muted">No documents are linked to ${p.display_name} yet.</p>`}
      </section>

      <section class="section" id="leads">
        <div class="section-head">
          <h2>Records found online <span class="count">${leads.filter((l) => l.status !== 'dismissed').length}</span></h2>
          ${editor && canChat() && !p.living ? html`<button class="btn btn-primary btn-small" id="research-btn">Find records online with AI</button>` : ''}
        </div>
        <p class="muted small">These were found by the AI searching the web. They are possible matches, not proven facts.
          ${editor ? 'Mark the good ones as "Keep" so visitors can see them, and "Not them" for wrong matches.' : ''}</p>
        <div id="research-status"></div>
        <div id="leads-list">${leadsList(leads, editor)}</div>
      </section>
    </div>`);

  wire(app, detail);
  const lastReport = detail.last_research;
  if (editor && lastReport?.status === 'running') followResearch(lastReport.id, p);
  else if (editor && lastReport?.status === 'done' && lastReport.result?.report) showReport(lastReport.result.report, lastReport.created_at);
  if (editor && query.get('research') === '1' && !p.living && canChat()) {
    history.replaceState(null, '', `#/person/${p.id}`);
    startResearch(p);
  }
  if (location.hash.endsWith('#leads')) $('#leads').scrollIntoView();
  return () => stopWatching?.();
}

function leadsList(leads, editor) {
  const visible = leads.filter((l) => editor || l.status === 'saved');
  if (!visible.length) return html`<p class="muted">Nothing yet.</p>`;
  return visible.map((l) => html`
    <div class="lead lead-${l.status}">
      <div class="lead-top">
        <a href="${/^https?:\/\//.test(l.url) ? l.url : '#'}" target="_blank" rel="noopener noreferrer" class="lead-title">${l.title || l.url}</a>
        <span class="badge badge-${l.confidence}">${l.confidence} match</span>
        ${l.status === 'saved' ? html`<span class="badge badge-saved">Kept</span>` : ''}
        ${l.status === 'dismissed' ? html`<span class="badge">Not them</span>` : ''}
      </div>
      <div class="muted small">${[l.source, l.record_type].filter(Boolean).join(' · ')}</div>
      ${l.summary ? html`<p>${l.summary}</p>` : ''}
      ${l.why ? html`<p class="small"><strong>Why it may match:</strong> ${l.why}</p>` : ''}
      ${editor ? html`<div class="lead-actions">
        ${l.status !== 'saved' ? html`<button class="btn btn-small" data-lead="${l.id}" data-status="saved">Keep</button>` : ''}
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
  on('[data-act=home]', async () => {
    try {
      await api.put('/api/settings', { root_person_id: p.id });
      sessionStorage.removeItem('tree-main');
      await loadSettings();
      toast(`The tree will now open on ${p.display_name}.`, 'success');
    } catch (err) {
      showError(err);
    }
  });
  on('[data-act=delete]', async () => {
    const ok = await confirmDialog(`Delete ${p.full_name} from the tree? Their documents stay in the archive, but their links to family members are removed.`, { okText: 'Delete', danger: true });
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
      title: 'Choose a photo for their card',
      wide: true,
      body: html`<div class="photo-choices">${images.map((d) => html`<button class="photo-choice" data-doc="${d.id}"><img src="${d.thumb_url}" alt=""><span>${d.title}</span></button>`)}</div>
        ${p.photo_url ? html`<button class="btn" data-doc="">Remove photo</button>` : ''}`,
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
      const ok = await confirmDialog('Remove this family link? Both people stay in the tree.', { okText: 'Remove link' });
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
  $('#leads-list', app).addEventListener('click', async (e) => {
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
  if (btn) btn.disabled = true;
  const controller = new AbortController();
  stopWatching = () => controller.abort();
  const draw = (job) => {
    if (!$('#research-status')) return;
    const steps = job.progress.slice(-8);
    setHTML(box, html`<div class="ai-progress">
      <div class="ai-progress-head"><span class="spinner"></span> Searching for records about ${p.display_name}. This usually takes one to three minutes. You can leave this page; it keeps going.</div>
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
      setHTML($('#leads-list'), leadsList(fresh.leads, true));
      const n = job.result?.saved?.length || 0;
      toast(n ? `Found ${plural(n, 'possible record')}.` : 'The search finished. No new records this time.', 'success');
    })
    .catch(showError);
}

function showReport(report, when) {
  const box = $('#research-status');
  if (!box || !report) return;
  setHTML(box, html`<div class="ai-report">
    <div class="muted small">AI research report${when ? `, ${new Date(`${when.replace(' ', 'T')}${when.includes('Z') ? '' : 'Z'}`).toLocaleDateString()}` : ''}</div>
    ${renderRichText(report)}</div>`);
}

