import { api } from './api.js';
import { html, $, openModal, formData, busy, showError, toast, personPicker, invalidatePeople } from './ui.js';

const DATE_HINT = 'e.g. 12 March 1901 or about 1890';

function personFields(p = {}) {
  const sex = p.sex || 'U';
  return html`
    <div class="grid-3">
      <label>First name<input name="first_name" value="${p.first_name || ''}"></label>
      <label>Middle name(s)<input name="middle_name" value="${p.middle_name || ''}"></label>
      <label>Last name<input name="last_name" value="${p.last_name || ''}"></label>
    </div>
    <div class="grid-3">
      <label>Maiden or birth surname<input name="maiden_name" value="${p.maiden_name || ''}" placeholder="If it changed"></label>
      <label>Nickname<input name="nickname" value="${p.nickname || ''}"></label>
      <fieldset class="radio-row"><legend>Sex</legend>
        <label><input type="radio" name="sex" value="M" ${sex === 'M' ? 'checked' : ''}> Male</label>
        <label><input type="radio" name="sex" value="F" ${sex === 'F' ? 'checked' : ''}> Female</label>
        <label><input type="radio" name="sex" value="U" ${sex === 'U' ? 'checked' : ''}> Not sure</label>
      </fieldset>
    </div>
    <div class="grid-2">
      <label>Birth date<input name="birth_date" value="${p.birth_date || ''}" placeholder="${DATE_HINT}"></label>
      <label>Birth place<input name="birth_place" value="${p.birth_place || ''}" placeholder="Town, county, state or country"></label>
    </div>
    <label class="check"><input type="checkbox" name="living" ${p.living ? 'checked' : ''}> Still living
      <span class="muted small">(their dates, places and story are hidden from visitors who are not signed in)</span></label>
    <div class="grid-2 death-fields">
      <label>Death date<input name="death_date" value="${p.death_date || ''}" placeholder="${DATE_HINT}"></label>
      <label>Death place<input name="death_place" value="${p.death_place || ''}"></label>
    </div>
    <div class="grid-2">
      <label>Buried at<input name="burial_place" value="${p.burial_place || ''}" placeholder="Cemetery and town"></label>
      <label>Occupation<input name="occupation" value="${p.occupation || ''}"></label>
    </div>
    <label>Life story and notes<textarea name="bio" rows="5" placeholder="Stories, memories, where they lived, what they were like...">${p.bio || ''}</textarea></label>`;
}

function wireLiving(form) {
  const box = $('input[name=living]', form);
  const death = $('.death-fields', form);
  const sync = () => death.classList.toggle('dim', box.checked);
  box.addEventListener('change', sync);
  sync();
}

export function editPersonModal(person, { onSaved } = {}) {
  openModal({
    title: person ? `Edit ${person.display_name}` : 'Add a person',
    wide: true,
    body: html`<form class="form">${personFields(person || {})}
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">${person ? 'Save changes' : 'Add person'}</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wireLiving(form);
      $('[data-cancel]', el).onclick = close;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', form);
        busy(btn, true, 'Saving...');
        try {
          const data = formData(form);
          let id = person?.id;
          if (person) await api.put(`/api/people/${person.id}`, data);
          else id = (await api.post('/api/people', data)).id;
          invalidatePeople();
          close();
          toast(person ? 'Saved.' : 'Person added.', 'success');
          onSaved?.(id);
        } catch (err) {
          showError(err);
          busy(btn, false);
        }
      };
    },
  });
}

const RELATIONS = {
  parent: 'Parent',
  spouse: 'Husband, wife or partner',
  child: 'Child',
  sibling: 'Brother or sister',
};

// detail is the response of GET /api/people/:id
export function addRelativeModal(detail, { onSaved, relation: initialRelation = 'child' } = {}) {
  const p = detail.person;
  const canSibling = detail.parents.length > 0;
  openModal({
    title: `Add a relative of ${p.display_name}`,
    wide: true,
    body: html`<form class="form">
      <fieldset class="radio-row big"><legend>This new person is ${p.display_name}'s...</legend>
        ${Object.entries(RELATIONS).map(([k, label]) => html`
          <label class="${k === 'sibling' && !canSibling ? 'disabled' : ''}" title="${k === 'sibling' && !canSibling ? 'Add a parent first, then brothers and sisters can be added' : ''}">
            <input type="radio" name="relation" value="${k}" ${k === initialRelation ? 'checked' : ''} ${k === 'sibling' && !canSibling ? 'disabled' : ''}> ${label}</label>`)}
      </fieldset>
      <div class="other-parent" hidden>
        <label>Other parent
          <select name="other_parent_id">
            ${detail.partners.map((sp) => html`<option value="${sp.id}">${sp.display_name}</option>`)}
            <option value="">Not known or not in the tree</option>
          </select></label>
      </div>
      <fieldset class="radio-row"><legend>Who is it?</legend>
        <label><input type="radio" name="mode" value="new" checked> Someone new</label>
        <label><input type="radio" name="mode" value="existing"> Someone already in the tree</label>
      </fieldset>
      <div class="mode-existing" hidden><label>Find them<div class="existing-picker"></div></label></div>
      <div class="mode-new">${personFields({ last_name: p.last_name })}</div>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Add</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wireLiving(form);
      $('[data-cancel]', el).onclick = close;
      const picker = personPicker($('.existing-picker', el), { exclude: [p.id] });
      const sync = () => {
        const rel = form.elements.relation.value;
        $('.other-parent', form).hidden = !(rel === 'child' && detail.partners.length);
        const existing = form.elements.mode.value === 'existing';
        $('.mode-existing', form).hidden = !existing;
        $('.mode-new', form).hidden = existing;
        const last = form.elements.last_name;
        if (rel === 'spouse' && last.value === p.last_name) last.value = '';
        if (rel !== 'spouse' && !last.value) last.value = p.last_name || '';
      };
      form.addEventListener('change', sync);
      sync();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', form);
        const data = formData(form);
        let relation = data.relation;
        let anchor = p.id;
        let otherParent = relation === 'child' ? data.other_parent_id : '';
        if (relation === 'sibling') {
          relation = 'child';
          anchor = detail.parents[0].id;
          otherParent = detail.parents[1]?.id || '';
        }
        busy(btn, true, 'Saving...');
        try {
          if (data.mode === 'existing') {
            const other = picker.getIds()[0];
            if (!other) throw new Error('Please choose a person from the list.');
            await api.post(`/api/people/${anchor}/relations`, { relation, other_id: other, other_parent_id: otherParent || undefined });
          } else {
            const fields = { ...data };
            delete fields.mode;
            delete fields.relation;
            delete fields.other_parent_id;
            await api.post('/api/people', { ...fields, relation, relative_id: anchor, other_parent_id: otherParent || undefined });
          }
          invalidatePeople();
          close();
          toast('Relative added.', 'success');
          onSaved?.();
        } catch (err) {
          showError(err);
          busy(btn, false);
        }
      };
    },
  });
}

export function editPartnershipModal(partner, { onSaved } = {}) {
  openModal({
    title: `Marriage or partnership with ${partner.display_name}`,
    body: html`<form class="form">
      <label>Type
        <select name="kind">
          ${[['married', 'Married'], ['partner', 'Partners'], ['divorced', 'Divorced'], ['engaged', 'Engaged']]
            .map(([v, l]) => html`<option value="${v}" ${partner.kind === v ? 'selected' : ''}>${l}</option>`)}
        </select></label>
      <div class="grid-2">
        <label>Date<input name="start_date" value="${partner.union_date || ''}" placeholder="${DATE_HINT}"></label>
        <label>Place<input name="start_place" value="${partner.union_place || ''}"></label>
      </div>
      <label>Ended (divorce or death)<input name="end_date" value="${partner.union_end || ''}"></label>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      $('[data-cancel]', el).onclick = close;
      form.onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api.put(`/api/partnerships/${partner.partnership_id}`, formData(form));
          close();
          onSaved?.();
        } catch (err) {
          showError(err);
        }
      };
    },
  });
}
