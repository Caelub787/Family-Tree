// Two records that might be the same person: showing them side by side, and
// joining them into one. Used on the import page and on a person's page.
import { api } from './api.js';
import {
  html, $, avatar, plural, icon, openModal, confirmDialog, showError, toast, busy, invalidatePeople, personPicker,
} from './ui.js';

const names = (list, max = 4) => {
  if (!list?.length) return '';
  const shown = list.slice(0, max).map((x) => x.name).join(', ');
  return list.length > max ? `${shown} and ${list.length - max} more` : shown;
};

// One side of the comparison.
function side(c) {
  const where = [
    c.from_file ? `From ${c.from_file}` : 'Added on this site',
    c.doc_count ? plural(c.doc_count, 'paper') : '',
    c.has_account ? 'Has an account' : '',
  ].filter(Boolean).join(' · ');
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : '');
  return html`<div class="match-side">
    <a class="match-head" href="#/person/${c.id}">${avatar(c, 'sm')}
      <span class="row-text"><span class="row-title">${c.full_name}</span><span class="row-sub">${c.life_span || 'No dates'}</span></span></a>
    <dl class="match-facts">
      ${fact('Born', c.birth)}
      ${fact('Died', c.death)}
      ${fact('Parents', names(c.parents))}
      ${fact(c.partners?.length > 1 ? 'Partners' : 'Partner', names(c.partners))}
      ${fact('Children', names(c.children))}
    </dl>
    ${!c.birth && !c.death && !c.parents?.length && !c.partners?.length && !c.children?.length
      ? html`<p class="muted small">Not much is known about this one yet.</p>` : ''}
    <div class="muted small match-where">${where}</div>
  </div>`;
}

export function pairHtml(a, b, reasons = []) {
  return html`
    ${reasons.length ? html`<div class="match-why">${reasons.map((r) => html`<span class="pill pill-teal">${r}</span>`)}</div>` : ''}
    <div class="match-pair">${side(a)}<span class="match-and" aria-hidden="true">and</span>${side(b)}</div>`;
}

// What to tell someone after joining.
export function joinedMessage(r) {
  const extra = (r.merged || []).slice(1).map((m) => m.name);
  let msg = `Joined into one person: ${r.merged?.[0]?.name || 'done'}.`;
  if (extra.length) msg += ` Their matching relatives were joined too (${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ` and ${extra.length - 5} more` : ''}).`;
  return msg;
}

export function showSkipped(r) {
  if (!r.skipped?.length) return;
  openModal({
    title: 'A few links were left out',
    body: html`<p>These didn't fit after joining, so they were left as they were. You can add them by hand if they're right.</p>
      <ul class="steps">${r.skipped.slice(0, 20).map((s) => html`<li>${s}</li>`)}</ul>
      <div class="form-actions"><button class="btn btn-primary" data-ok>Okay</button></div>`,
    onMount(el, close) {
      $('[data-ok]', el).onclick = close;
    },
  });
}

const CONFIRM = 'Everything from both (dates, places, family, papers and photos) ends up on one person. This can\'t be undone.';

// Join a "might be the same person" pair. keepId says which record stays.
export async function joinSuggestion(suggestionId, keepId = null) {
  if (!(await confirmDialog(CONFIRM, { title: 'Join these two?', okText: 'Yes, join them' }))) return null;
  const r = await api.post(`/api/merge-suggestions/${suggestionId}/merge`, keepId ? { keep_id: keepId } : {});
  invalidatePeople();
  sessionStorage.removeItem('tree-main');
  toast(joinedMessage(r), 'success', 7000);
  showSkipped(r);
  return r;
}

// Side by side, with buttons to join them or say they're different people.
export async function compareModal(personId, otherId, { suggestionId = null, onDone } = {}) {
  const { person, other } = await api.get(`/api/people/${personId}/compare/${otherId}`);
  openModal({
    title: 'Are these the same person?',
    wide: true,
    body: html`${pairHtml(person, other)}
      <div class="form-actions">
        ${suggestionId ? html`<button type="button" class="btn" data-no>Not the same</button>` : html`<button type="button" class="btn" data-cancel>Cancel</button>`}
        <button type="button" class="btn btn-primary" data-yes>${icon('check')} Same person, join them</button>
      </div>`,
    onMount(el, close) {
      $('[data-cancel]', el)?.addEventListener('click', close);
      $('[data-no]', el)?.addEventListener('click', async (e) => {
        busy(e.currentTarget, true, 'Saving...');
        try {
          await api.post(`/api/merge-suggestions/${suggestionId}/dismiss`);
          close();
          toast('Got it. They stay as two people.', 'success');
          onDone?.();
        } catch (err) {
          showError(err);
          busy(e.currentTarget, false);
        }
      });
      $('[data-yes]', el).onclick = async (e) => {
        const btn = e.currentTarget;
        try {
          let r;
          if (suggestionId) r = await joinSuggestion(suggestionId, personId);
          else {
            if (!(await confirmDialog(CONFIRM, { title: 'Join these two?', okText: 'Yes, join them' }))) return;
            busy(btn, true, 'Joining...');
            r = await api.post(`/api/people/${personId}/merge`, { other_id: otherId });
            invalidatePeople();
            sessionStorage.removeItem('tree-main');
            toast(joinedMessage(r), 'success', 7000);
            showSkipped(r);
          }
          if (!r) return;
          close();
          onDone?.(r);
        } catch (err) {
          showError(err);
          busy(btn, false);
        }
      };
    },
  });
}

// "This person is on the tree twice": pick the other record, then compare.
export function findDoubleModal(person, { onDone } = {}) {
  openModal({
    title: `Is ${person.display_name} on the tree twice?`,
    body: html`<p class="muted small">Pick the other record. You'll see both side by side before anything is joined.</p>
      <label>The other one<div class="double-picker"></div></label>
      <div class="form-actions"><button type="button" class="btn" data-cancel>Cancel</button></div>`,
    onMount(el, close) {
      $('[data-cancel]', el).onclick = close;
      personPicker($('.double-picker', el), {
        exclude: [person.id],
        placeholder: 'Type their name...',
        async onPick(id) {
          try {
            close();
            await compareModal(person.id, id, { onDone });
          } catch (err) {
            showError(err);
          }
        },
      });
    },
  });
}

// A small list for a person's page: records that might be them.
export function maybeSameCard(list) {
  if (!list?.length) return '';
  return html`<section class="card maybe-card">
    <h2>Might be on the tree twice</h2>
    <p class="muted small">These look a lot like this person. Have a look and join them if they're the same.</p>
    ${list.map((x) => html`<div class="maybe-row">
      <a class="mini-rel" href="#/person/${x.id}">${avatar(x, 'sm')}
        <span class="row-text"><span class="row-title">${x.display_name}</span><span class="row-sub">${x.life_span || 'No dates'}</span></span></a>
      <button class="btn btn-small btn-soft" data-compare="${x.id}" data-sug="${x.suggestion_id}">Compare</button>
    </div>`)}
  </section>`;
}

export function wireMaybeSame(root, personId, onDone) {
  root.querySelectorAll('[data-compare]').forEach((b) => {
    b.onclick = async () => {
      try {
        await compareModal(personId, Number(b.dataset.compare), { suggestionId: Number(b.dataset.sug), onDone });
      } catch (err) {
        showError(err);
      }
    };
  });
}

