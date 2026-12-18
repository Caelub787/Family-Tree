// "Is Adam their other parent too?" When a parent has a partner who isn't
// linked to the kids yet, that partner is very often the other parent nobody
// added. These cards offer the link in one tap, or for all the kids at once.
import { api } from './api.js';
import { html, $, $$, avatar, showError, toast, invalidatePeople, icon, busy } from './ui.js';
import { partnerLabel } from './forms.js';

const first = (p) => (p.display_name || '').split(' ')[0] || p.display_name;
const owner = (name) => `${name}${/s$/i.test(name) ? "'" : "'s"}`;

export function parentHintsHtml(detail) {
  const hints = detail.parent_hints;
  if (!hints || (!hints.missing.length && !hints.kids.length)) return '';
  const p = detail.person;
  const me = first(p);
  return html`<div class="parent-hints">
    ${hints.missing.map((h) => html`<div class="hint-card" data-hint-one="${h.id}">
      <div class="hint-card-head">${avatar(h, 'sm')}
        <p><strong>Is ${h.display_name} ${owner(me)} parent too?</strong>
        <span class="muted small">${h.display_name} is ${h.via ? `${owner(h.via.display_name)} ${partnerLabel(h.sex, h.union_kind, h.union_end_reason)}` : 'a partner of one of their parents'}, but isn't linked to ${me} yet.</span></p>
      </div>
      <div class="hint-actions">
        <button type="button" class="btn btn-small btn-primary" data-hint-kind="birth">Yes, by birth</button>
        <button type="button" class="btn btn-small" data-hint-kind="adopted">Adopted</button>
        <button type="button" class="btn btn-small" data-hint-kind="step">Step parent</button>
        <button type="button" class="btn btn-small btn-ghost" data-hint-no>No</button>
      </div>
    </div>`)}
    ${hints.kids.map((g, i) => html`<div class="hint-card" data-hint-group="${i}">
      <div class="hint-card-head">${avatar(g.partner, 'sm')}
        <p><strong>Add ${g.partner.display_name} as a parent of ${g.parent.id === p.id ? `${owner(me)} kids` : `${owner(first(g.parent))} kids`}?</strong>
        <span class="muted small">${g.kids.length === 1 ? 'This child of' : 'These kids of'} ${g.parent.display_name} don't list ${g.partner.display_name} as a parent yet. Tick the ones that are ${owner(first(g.partner))}.</span></p>
      </div>
      <div class="hint-kids">${g.kids.map((k) => html`<label class="hint-kid">
        <input type="checkbox" value="${k.id}" ${g.ex ? '' : 'checked'}>
        ${avatar(k, 'xs')}<span class="row-text"><span class="row-title">${k.display_name}</span>
        ${k.life_span ? html`<span class="row-sub">${k.life_span}</span>` : ''}</span></label>`)}</div>
      <div class="hint-actions">
        <select class="hint-kind" aria-label="How they are related">
          <option value="birth">By birth</option><option value="adopted">Adopted</option><option value="step">Step parent</option>
        </select>
        <button type="button" class="btn btn-small btn-primary" data-hint-add>${icon('plus')} Add to the ticked ones</button>
        <button type="button" class="btn btn-small btn-ghost" data-hint-skip>Not ${owner(first(g.partner))}</button>
      </div>
    </div>`)}
  </div>`;
}

export function wireParentHints(app, detail, onDone) {
  const hints = detail.parent_hints;
  if (!hints) return;
  const p = detail.person;
  const done = (msg) => {
    invalidatePeople();
    toast(msg, 'success');
    onDone?.();
  };
  $$('[data-hint-one]', app).forEach((card) => {
    const parentId = Number(card.dataset.hintOne);
    const h = hints.missing.find((x) => x.id === parentId);
    $$('[data-hint-kind]', card).forEach((b) => {
      b.onclick = async () => {
        busy(b, true, 'Saving...');
        try {
          await api.post('/api/parent-links/bulk', { parent_id: parentId, child_ids: [p.id], kind: b.dataset.hintKind });
          done(`${h.display_name} is now listed as ${owner(first(p))} parent.`);
        } catch (err) {
          showError(err);
          busy(b, false);
        }
      };
    });
    $('[data-hint-no]', card).onclick = async () => {
      try {
        await api.post('/api/parent-hints/skip', { parent_id: parentId, child_ids: [p.id] });
        card.remove();
      } catch (err) {
        showError(err);
      }
    };
  });
  $$('[data-hint-group]', app).forEach((card) => {
    const g = hints.kids[Number(card.dataset.hintGroup)];
    const ticked = () => $$('.hint-kid input:checked', card).map((x) => Number(x.value));
    const add = $('[data-hint-add]', card);
    const skip = $('[data-hint-skip]', card);
    const sync = () => {
      const n = ticked().length;
      add.disabled = !n;
      skip.disabled = !n;
    };
    card.addEventListener('change', sync);
    sync();
    add.onclick = async () => {
      const ids = ticked();
      busy(add, true, 'Saving...');
      try {
        await api.post('/api/parent-links/bulk', { parent_id: g.partner.id, child_ids: ids, kind: $('.hint-kind', card).value });
        done(ids.length === 1 ? `Added ${g.partner.display_name} as a parent.` : `Added ${g.partner.display_name} as a parent of ${ids.length} people.`);
      } catch (err) {
        showError(err);
        busy(add, false);
      }
    };
    skip.onclick = async () => {
      try {
        await api.post('/api/parent-hints/skip', { parent_id: g.partner.id, child_ids: ticked() });
        onDone?.();
      } catch (err) {
        showError(err);
      }
    };
  });
}
