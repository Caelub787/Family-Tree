import { api, watchJob } from '../api.js';
import { isEditor, isFamily, canUseAI, loadSettings, me } from '../app.js';
import {
  html, setHTML, $, $$, avatar, docCard, renderRichText, showError, toast, confirmDialog,
  invalidatePeople, plural, icon, cap, mapUrl,
} from '../ui.js';
import {
  editPersonModal, addRelativeModal, editPartnershipModal, editParentLinkModal, residenceModal,
  PARENT_WORD, CHILD_WORD, NAME_TYPES, partnerLabel, partnersHeading,
} from '../forms.js';
import { profilePhotoModal } from '../photo.js';
import { canPickViewer, chooseViewer, clearViewer } from '../viewer.js';
import { maybeSameCard, wireMaybeSame, findDoubleModal } from '../doubles.js';
import { parentHintsHtml, wireParentHints } from '../parenthints.js';
import {
  authorToggle, wireAuthorToggle, loadAuthors, byNote, byRow, blameHtml,
} from '../authors.js';

let stopWatching = null;

const year = (s) => Number((String(s || '').match(/\b(\d{4})\b/) || [])[1]) || 9999;

// "Married 1946, Scranton. Divorced 1960."
export function unionText(r) {
  const parts = [];
  const start = { married: 'Married', engaged: 'Engaged', partner: 'Together', coparents: 'Had children together' }[r.kind] || '';
  if (start || r.union_date) parts.push(`${start || 'Together'}${r.union_date ? ` ${r.union_date}` : ''}${r.union_place ? `, ${r.union_place}` : ''}`);
  const end = { divorced: 'Divorced', separated: 'Separated', annulled: 'Annulled', ended: 'Split up' }[r.union_end_reason];
  if (end) parts.push(`${end}${r.union_end ? ` ${r.union_end}` : ''}`);
  else if (r.union_end_reason === 'death' && r.union_end) parts.push(`Together until ${r.union_end}`);
  if (r.kind === 'married' && !r.union_date && !end && parts.length === 1 && parts[0] === 'Married') return '';
  return parts.length ? `${parts.join('. ')}.` : '';
}

export async function render(app, { params, query }) {
  const id = Number(params[0]);
  const [detail, authors] = await Promise.all([api.get(`/api/people/${id}`), loadAuthors('people', id)]);
  const p = detail.person;
  // Who last changed each part, when "Show who edited what" is on.
  const by = { ...(authors?.fields || {}) };
  const photoBy = [by.avatar_file, by.photo_doc_id].filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  delete by.avatar_file;
  delete by.photo_doc_id;
  if (photoBy) by.photo = photoBy;
  const links = authors?.links || {};
  const editor = isEditor();
  const family = isFamily();
  const user = me();
  const canClaim = !!user && !user.person_id && (p.living || detail.could_be_living) && !detail.account_name;
  const fact = (label, value, key) => (value ? html`<dt>${label}</dt><dd>${value}${byNote(by[key])}</dd>` : '');
  // Places open in the phone's map app.
  const placeFact = (label, value, key) => (value ? html`<dt>${label}</dt><dd><a class="place-link" href="${mapUrl(value)}" target="_blank" rel="noopener">${value}</a>${byNote(by[key])}</dd>` : '');

  const partnerHead = partnersHeading(detail.partners);
  const relGroup = (label, list, relation) => (list.length ? html`
    <div class="fam-group">
      <h3>${label}</h3>
      ${list.map((r) => {
        const kindTag = relation === 'parent' ? PARENT_WORD[r.link_kind] : relation === 'child' ? CHILD_WORD[r.link_kind]
          : relation === 'spouse' && partnerHead.each ? cap(partnerLabel(r.sex, r.kind, r.union_end_reason)) : '';
        const union = relation === 'spouse' ? unionText(r) : '';
        return html`<div class="fam-item ${r.guess ? 'is-guess' : ''}">
          <a class="mini-rel" href="#/person/${r.id}">
            ${avatar(r, 'sm')}
            <span class="row-text"><span class="row-title">${r.display_name}</span>
              <span class="row-sub">${r.relationship === 'you' ? 'You' : [cap(r.relationship), r.life_span].filter(Boolean).join(' · ')}</span></span>
            <span class="row-end">${kindTag ? html`<span class="pill pill-soft">${kindTag}</span>` : ''}${r.guess ? html`<span class="pill pill-guess" title="This link is a guess">? Guess</span>` : ''}</span>
          </a>
          ${union ? html`<div class="fam-note">${union}</div>` : ''}
          ${links[r.id] ? html`<div class="fam-note">${byNote(links[r.id], 'Linked')}</div>` : ''}
          ${relation === 'spouse' && r.union_notes ? html`<div class="fam-note muted">${r.union_notes}</div>` : ''}
          ${r.guess && r.guess_note ? html`<div class="guess-why"><strong>Why we think so:</strong> ${r.guess_note}</div>` : ''}
          ${detail.can_edit && relation ? html`<div class="fam-tools">
            ${relation === 'spouse'
              ? html`<button class="link-btn" data-partner="${r.partnership_id}">${icon('edit')} Details</button>`
              : html`<button class="link-btn" data-link="${relation}" data-other="${r.id}">${icon('edit')} Change</button>`}
            <button class="link-btn danger" data-unlink="${relation}" data-other="${r.id}">Remove link</button></div>` : ''}
        </div>`;
      })}
    </div>` : '');

  const names = p.other_names || [];
  const homes = (p.residences || []).map((h, i) => ({ ...h, i })).sort((a, b) => year(a.from || a.to) - year(b.from || b.to));
  const showHomes = !p.details_hidden && (homes.length || detail.can_edit);

  const leads = detail.leads;
  const hasFacts = p.birth_date || p.birth_place || p.death_date || p.death_place || p.burial_place || p.occupation || names.length;
  const hasFamily = detail.parents.length + detail.partners.length + detail.children.length + detail.siblings.length > 0;
  const showLeads = leads.length || (canUseAI() && !p.living);

  setHTML(app, html`
    <div class="page person-page">
      <div class="hero">
        ${detail.can_edit
          ? html`<button type="button" class="hero-photo" data-act="photo-hero" aria-label="${p.photo_url ? 'Change' : 'Add'} their photo">
              ${avatar(p, 'xl')}<span class="cam-badge">${icon('camera')}</span></button>`
          : avatar(p, 'xl')}
        <div class="hero-main">
          <h1>${p.full_name}</h1>
          <div class="hero-sub">${p.life_span}${p.nickname && (p.first_name || p.middle_name || p.last_name) ? html` · "${p.nickname}"` : ''}</div>
          <div class="hero-pills">
            ${detail.is_me ? html`<span class="pill pill-you">This is you</span>` : detail.relationship ? html`<span class="pill">Your ${detail.relationship}</span>` : ''}
            ${detail.account_name && !detail.is_me ? html`<span class="pill pill-teal">${icon('check')} On the site</span>` : ''}
          </div>
          ${canPickViewer() && detail.is_me ? html`<button type="button" class="link-btn" data-act="not-me">Not you? Change who you are</button>` : ''}
          ${authors?.added ? byNote(authors.added, 'Added') : detail.added_by ? html`<div class="muted small">Added by ${detail.added_by}</div>` : ''}
          ${byRow(by, [['first_name', 'First name'], ['middle_name', 'Middle name'], ['last_name', 'Last name'], ['maiden_name', 'Maiden name'],
            ['nickname', 'Nickname'], ['sex', 'Sex'], ['living', 'Living'], ['photo', 'Photo']])}
          <div class="action-row">
            <a class="btn btn-small" href="#/?person=${p.id}">${icon('tree')} In the tree</a>
            ${canClaim ? html`<button class="btn btn-small btn-clay" data-act="claim">${icon('user')} This is me</button>` : ''}
            ${canPickViewer() && !detail.is_me ? html`<button class="btn btn-small btn-clay" data-act="pick-me" title="See how everyone is related to this person">${icon('user')} This is me</button>` : ''}
            ${detail.can_edit ? html`<button class="btn btn-small" data-act="edit">${icon('edit')} Edit</button>` : ''}
            ${family ? html`<button class="btn btn-small" data-act="relative">${icon('plus')} Add relative</button>` : ''}
            ${family ? html`<a class="btn btn-small" href="#/upload?person=${p.id}">${icon('camera')} Add papers</a>` : ''}
            ${detail.can_edit ? html`<button class="btn btn-small" data-act="photo">${icon('photo')} ${p.photo_url ? 'Change photo' : 'Add photo'}</button>` : ''}
            ${editor ? html`<button class="btn btn-small" data-act="home" title="The tree opens on this person">${icon('home')} Make home</button>` : ''}
            ${editor ? html`<a class="btn btn-small" href="#/history?person=${p.id}">${icon('refresh')} History</a>` : ''}
            ${detail.can_delete ? html`<button class="btn btn-small btn-danger-ghost" data-act="delete">${icon('trash')} Delete</button>` : ''}
          </div>
          ${authorToggle()}
        </div>
      </div>

      ${p.details_hidden ? html`<div class="notice">This person is living, so their details are only shown to signed in family.</div>` : ''}
      ${detail.maybe_still_living ? html`<div class="notice notice-ask">
        <p><strong>Is ${p.display_name} still living?</strong> They're marked as passed away, but there's no date or place of death.
          While they're marked that way, anyone can see their details, and they can't find themselves when they join.</p>
        <div class="action-row"><button class="btn btn-small btn-primary" data-act="still-living">${icon('check')} Yes, still living</button>
          <button class="btn btn-small" data-act="edit">No, add when they died</button></div>
      </div>` : ''}
      ${editor ? maybeSameCard(detail.maybe_same) : ''}

      <div class="person-grid">
        <div>
          ${hasFacts ? html`<section class="card">
            <h2>Life</h2>
            <dl class="facts">
              ${fact('Born', p.birth_date, 'birth_date')}
              ${placeFact('Birth place', p.birth_place, 'birth_place')}
              ${fact('Died', p.death_date, 'death_date')}
              ${placeFact('Death place', p.death_place, 'death_place')}
              ${placeFact('Buried', p.burial_place, 'burial_place')}
              ${fact('Work', p.occupation, 'occupation')}
              ${names.length ? html`<dt>Other names</dt><dd><ul class="name-list">${names.map((n) => html`<li>
                <strong>${n.name}</strong> <span class="muted small">${NAME_TYPES[n.type] || 'Other name'}${n.date ? `, ${n.date}` : ''}</span>
                ${n.note ? html`<div class="small">${n.note}</div>` : ''}</li>`)}</ul>${byNote(by.other_names)}</dd>` : ''}
            </dl>
          </section>` : ''}
          <section class="card">
            <h2>Family</h2>
            ${parentHintsHtml(detail)}
            ${hasFamily ? html`
              ${relGroup('Parents', detail.parents, 'parent')}
              ${relGroup(partnerHead.heading, detail.partners, 'spouse')}
              ${relGroup('Children', detail.children, 'child')}
              ${relGroup('Brothers and sisters', detail.siblings, null)}`
              : html`<p class="muted small">No family linked yet.</p>`}
            ${editor ? html`<div class="fam-foot"><button class="link-btn" data-act="double">${icon('people')} On the tree twice? Join them</button></div>` : ''}
          </section>
          ${showHomes ? html`<section class="card">
            <div class="section-head"><h2>Places they lived</h2>
              ${detail.can_edit ? html`<button class="btn btn-small btn-soft" data-act="add-home">${icon('plus')} Add a place</button>` : ''}</div>
            ${homes.length ? byRow(by, [['residences', 'Last change']]) : ''}
            ${homes.length ? html`<ul class="homes">${homes.map((h) => {
              const where = [h.address, h.place].filter(Boolean).join(', ');
              const when = h.from && h.to ? `${h.from} to ${h.to}` : h.from ? `From ${h.from}` : h.to ? `Until ${h.to}` : '';
              return html`<li class="home">
                <span class="home-pin">${icon('pin')}</span>
                <div class="home-text">
                  <div class="home-where">${h.place || h.address || 'Somewhere'}</div>
                  ${h.address && h.place ? html`<div class="small">${h.address}</div>` : ''}
                  ${when ? html`<div class="muted small">${when}</div>` : ''}
                  ${h.note ? html`<div class="home-note">${h.note}</div>` : ''}
                  <div class="home-actions">
                    ${where ? html`<a class="link-btn" href="${mapUrl(where)}" target="_blank" rel="noopener">${icon('map')} Open in Maps</a>` : ''}
                    ${detail.can_edit ? html`<button type="button" class="link-btn" data-home="${h.i}">${icon('edit')} Change</button>` : ''}
                  </div>
                </div></li>`;
            })}</ul>`
              : html`<p class="muted small">No places yet. Where did ${p.first_name || p.display_name} grow up, live or work? Add the address if you know it, or just the town and a note.</p>`}
          </section>` : ''}
        </div>
        <div>
          ${p.bio ? html`<section class="card"><h2>Their story</h2>${authors?.lines?.bio
            ? blameHtml(authors.lines.bio, { rich: true })
            : html`<div class="prose">${renderRichText(p.bio)}</div>`}</section>` : ''}
          <section class="${p.bio ? 'section' : ''}">
            <div class="section-head">
              <h2>Papers and photos <span class="count">${detail.documents.length}</span></h2>
            </div>
            ${detail.documents.length
              ? html`<div class="doc-grid">${detail.documents.map((d) => docCard(d, { showPeople: false }))}</div>`
              : html`<div class="card-flat empty empty-art">${icon('photo')}
                  <p>No papers or photos of ${p.first_name || p.display_name} yet.${family ? ' If you have one tucked away somewhere, add it here.' : ''}</p>
                  ${family ? html`<a class="btn btn-clay" href="#/upload?person=${p.id}">${icon('camera')} Add papers or photos</a>` : ''}</div>`}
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
  $$('[data-act=edit]', app).forEach((b) => {
    b.onclick = () => editPersonModal(p, { onSaved: rerender });
  });
  on('[data-act=still-living]', async () => {
    try {
      await api.put(`/api/people/${p.id}`, { living: true });
      invalidatePeople();
      toast(`${p.display_name} is marked as living. Their details are private again.`, 'success');
      rerender();
    } catch (err) {
      showError(err);
    }
  });
  on('[data-act=relative]', () => addRelativeModal(detail, { onSaved: rerender }));
  on('[data-act=double]', () => findDoubleModal(p, { onDone: rerender }));
  wireMaybeSame(app, p.id, rerender);
  wireParentHints(app, detail, rerender);
  wireAuthorToggle(rerender);
  on('[data-act=pick-me]', () => chooseViewer(p.id));
  on('[data-act=not-me]', () => clearViewer());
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
  const photo = () => profilePhotoModal(p, { docs: detail.documents, onSaved: rerender });
  on('[data-act=photo]', photo);
  on('[data-act=photo-hero]', photo);
  on('[data-act=add-home]', () => residenceModal(p, null, { onSaved: rerender }));
  $$('[data-home]', app).forEach((b) => {
    b.onclick = () => residenceModal(p, Number(b.dataset.home), { onSaved: rerender });
  });
  $$('[data-link]', app).forEach((b) => {
    b.onclick = () => {
      const other = Number(b.dataset.other);
      const isParent = b.dataset.link === 'parent';
      const r = (isParent ? detail.parents : detail.children).find((x) => x.id === other);
      editParentLinkModal({
        parent: isParent ? r : p, child: isParent ? p : r, kind: r.link_kind, guess: r.guess, guess_note: r.guess_note,
      }, { onSaved: rerender });
    };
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
