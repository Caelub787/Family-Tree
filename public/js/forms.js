import { api } from './api.js';
import { html, $, $$, openModal, formData, busy, showError, toast, personPicker, invalidatePeople, icon, getPeopleList, setHTML } from './ui.js';
import { dateField } from './datefield.js';
import { placeField, placeBox } from './placefield.js';

// Other names someone went by. Same list as the server.
export const NAME_TYPES = {
  married: 'Married name',
  birth: 'Birth name',
  changed: 'Changed name',
  immigration: 'Name before coming over',
  nickname: 'Nickname',
  aka: 'Also known as',
  religious: 'Religious name',
  other: 'Other name',
};

export const PARTNER_KINDS = {
  married: 'Married',
  partner: 'Together, not married',
  coparents: 'Had kids together, not a couple',
  engaged: 'Engaged',
  unknown: 'Not sure',
};

// What someone is to the person whose page you're on: "husband", "ex wife",
// "partner", "fiancée". A couple who split up is an ex, even with kids
// together; one ending by a death isn't. Matches the labels the server uses.
export function partnerLabel(sex, kind, end) {
  const k = kind || 'married';
  const pick = (m, f, u) => (sex === 'M' ? m : sex === 'F' ? f : u);
  const over = !!end && end !== 'death' && !(end === 'separated' && k === 'married');
  const ex = over ? 'ex ' : '';
  if (k === 'coparents') return pick("child's father", "child's mother", "child's other parent");
  if (k === 'partner' || k === 'unknown') return `${ex}partner`;
  if (k === 'engaged') return ex + pick('fiancé', 'fiancée', 'fiancé');
  return ex + pick('husband', 'wife', 'spouse');
}

const PLURAL = {
  husband: 'Husbands', wife: 'Wives', spouse: 'Husbands and wives', partner: 'Partners', 'fiancé': 'Fiancés', 'fiancée': 'Fiancées',
  "child's father": 'Other parents', "child's mother": 'Other parents', "child's other parent": 'Other parents',
};

// The heading over someone's list of husbands, wives and partners. One person:
// what they are ("Ex husband"). More: "Husbands", "Husbands and partners".
// With more than one, each row also says which (husband, ex husband...).
export function partnersHeading(list) {
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (list.length === 1) {
    const r = list[0];
    return { heading: cap(partnerLabel(r.sex, r.kind, r.union_end_reason)), each: false };
  }
  const kinds = [...new Set(list.map((r) => PLURAL[partnerLabel(r.sex, r.kind, r.union_end_reason).replace(/^ex /, '')] || 'Partners'))];
  const heading = kinds.length === 1 ? kinds[0] : kinds.length === 2 ? `${kinds[0]} and ${kinds[1].toLowerCase()}` : 'Husbands, wives and partners';
  return { heading, each: true };
}

const PARTNER_END_WORD = { divorced: 'divorced', separated: 'separated', death: 'ended by a death', annulled: 'annulled', ended: 'split up' };
const END_CHOICES = {
  '': 'No, still together',
  divorced: 'Divorced',
  separated: 'Separated',
  ended: 'Ended',
  death: 'One of them died',
  annulled: 'Annulled',
};

const LINK_KINDS = {
  birth: 'By birth',
  adopted: 'Adopted',
  step: 'Step',
  foster: 'Foster',
  guardian: 'Guardian',
};

// What a parent is called on their child's page, and the other way round.
export const PARENT_WORD = { adopted: 'Adoptive parent', step: 'Stepparent', foster: 'Foster parent', guardian: 'Guardian' };
export const CHILD_WORD = { adopted: 'Adopted', step: 'Stepchild', foster: 'Foster child', guardian: 'In their care' };

const PERSON_KEYS = ['first_name', 'middle_name', 'last_name', 'maiden_name', 'nickname', 'sex', 'birth_date', 'birth_place',
  'death_date', 'death_place', 'burial_place', 'occupation', 'living', 'bio', 'other_names', 'residences'];

function seg(name, options, current) {
  return html`<div class="seg seg-wrap">${Object.entries(options).map(([v, l]) => html`
    <label><input type="radio" name="${name}" value="${v}" ${v === current ? 'checked' : ''}><span>${l}</span></label>`)}</div>`;
}

// A labelled calendar box. Not inside a <label>, so tapping the words doesn't
// open and close the calendar by accident.
export function dateBox(label, name, value, { placeholder = 'Pick a date', field = null, labelAttr = '' } = {}) {
  return html`<div class="field"><span class="field-label" ${labelAttr ? `data-${labelAttr}` : ''}>${label}</span>${dateField(name, value, { placeholder, field })}</div>`;
}

/* ---------- Lists inside a form: other names and places lived ---------- */

function nameRow(n = {}) {
  const type = n.type || 'married';
  return html`<div class="list-row" data-row>
    <div class="grid-2">
      <label>Kind of name<select data-f="type">${Object.entries(NAME_TYPES).map(([v, l]) => html`<option value="${v}" ${v === type ? 'selected' : ''}>${l}</option>`)}</select></label>
      <label>Name<input data-f="name" value="${n.name || ''}" placeholder="The full name they went by" autocomplete="off"></label>
    </div>
    <div class="grid-2">
      ${dateBox('Since when', '', n.date, { field: 'date', placeholder: 'If you know it' })}
      <label>Note<input data-f="note" value="${n.note || ''}" placeholder="Like: took his name when they married"></label>
    </div>
    <button type="button" class="link-btn danger" data-remove-row>${icon('trash')} Remove this name</button>
  </div>`;
}

export function homeRow(h = {}) {
  return html`<div class="list-row" data-row>
    <div class="field"><span class="field-label">Town or area</span>${placeField('', h.place, { field: 'place', placeholder: 'Pick the town', title: 'Town or area' })}</div>
    <label>Street address <span class="hint-inline">if you know it</span><input data-f="address" value="${h.address || ''}" placeholder="123 Main Street" autocomplete="off"></label>
    <div class="grid-2">
      ${dateBox('Moved in', '', h.from, { field: 'from', placeholder: 'When they got there' })}
      ${dateBox('Moved out', '', h.to, { field: 'to', placeholder: 'When they left' })}
    </div>
    <label>About this place<textarea data-f="note" rows="2" placeholder="Like: lived on a ranch outside town with her grandparents">${h.note || ''}</textarea></label>
    <button type="button" class="link-btn danger" data-remove-row>${icon('trash')} Remove this place</button>
  </div>`;
}

const LISTS = {
  other_names: { row: nameRow, add: 'Add a name' },
  residences: { row: homeRow, add: 'Add a place' },
};

function listEditor(key, items = []) {
  return html`<div class="list-editor" data-list="${key}">
    <input type="hidden" name="${key}" value="${JSON.stringify(items)}">
    <div class="list-rows">${items.map((x) => LISTS[key].row(x))}</div>
    <button type="button" class="btn btn-small btn-soft" data-add-row>${icon('plus')} ${LISTS[key].add}</button>
  </div>`;
}

function readRows(editor) {
  return $$('[data-row]', editor).map((row) => {
    const item = {};
    $$('[data-f]', row).forEach((el) => {
      item[el.dataset.f] = el.value.trim();
    });
    $$('input[data-field]', row).forEach((el) => {
      item[el.dataset.field] = el.value.trim();
    });
    return item;
  });
}

export function wireLists(form) {
  $$('[data-list]', form).forEach((editor) => {
    const key = editor.dataset.list;
    const hidden = $(`input[name="${key}"]`, editor);
    const save = () => {
      hidden.value = JSON.stringify(readRows(editor));
    };
    editor.addEventListener('input', save);
    editor.addEventListener('change', save);
    editor.addEventListener('click', (e) => {
      if (e.target.closest('[data-add-row]')) {
        $('.list-rows', editor).insertAdjacentHTML('beforeend', String(LISTS[key].row({})));
        const rows = $$('[data-row]', editor);
        rows[rows.length - 1].querySelector('input[data-f], select[data-f]')?.focus({ preventScroll: true });
        rows[rows.length - 1].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        save();
      }
      const remove = e.target.closest('[data-remove-row]');
      if (remove) {
        remove.closest('[data-row]').remove();
        save();
      }
    });
  });
}

/* ---------- The person form ---------- */

// Shared person form. Only the common boxes show at first, the rest sit under "More details".
export function personFields(p = {}, { lockLiving = false } = {}) {
  const sex = p.sex || 'U';
  const names = p.other_names || [];
  const homes = p.residences || [];
  const extra = p.middle_name || p.maiden_name || p.nickname || p.burial_place || p.occupation || p.bio || names.length || homes.length;
  // Someone new counts as living until a death date or a very old birthday says
  // otherwise, so nobody's private details show by mistake.
  const isNew = !p.id;
  const living = isNew ? !p.death_date : !!p.living;
  return html`
    <div class="grid-2">
      <label>First name<input name="first_name" value="${p.first_name || ''}" autocomplete="off"></label>
      <label>Last name<input name="last_name" value="${p.last_name || ''}" autocomplete="off"></label>
    </div>
    <fieldset><legend>Sex</legend><div class="seg">
      <label><input type="radio" name="sex" value="M" ${sex === 'M' ? 'checked' : ''}><span>Male</span></label>
      <label><input type="radio" name="sex" value="F" ${sex === 'F' ? 'checked' : ''}><span>Female</span></label>
      <label><input type="radio" name="sex" value="U" ${sex === 'U' ? 'checked' : ''}><span>Not sure</span></label>
    </div></fieldset>
    <div class="grid-2">
      ${dateBox('Birthday', 'birth_date', p.birth_date, { placeholder: 'Pick their birthday' })}
      ${placeBox('Birth place', 'birth_place', p.birth_place, { placeholder: 'Pick where they were born' })}
    </div>
    ${lockLiving ? '' : html`<label class="check"><input type="checkbox" name="living" ${living ? 'checked' : ''} data-auto="${isNew ? '1' : ''}"><span>Still living
      <span class="hint">Their dates, places and story are only shown to signed in family.</span></span></label>
    <div class="grid-2 death-fields">
      ${dateBox('Death date', 'death_date', p.death_date)}
      ${placeBox('Death place', 'death_place', p.death_place, { placeholder: 'Pick where they died' })}
    </div>`}
    <details class="more" ${extra ? 'open' : ''}><summary>More details</summary>
      <div class="grid-2">
        <label>Middle name(s)<input name="middle_name" value="${p.middle_name || ''}"></label>
        <label>Nickname<input name="nickname" value="${p.nickname || ''}"></label>
      </div>
      <label>Maiden or birth surname<input name="maiden_name" value="${p.maiden_name || ''}" placeholder="If it changed when they married"></label>
      <div class="grid-2">
        ${lockLiving ? '' : placeBox('Buried at', 'burial_place', p.burial_place, { placeholder: 'Pick the town', title: 'Where they are buried' })}
        <label>Work<input name="occupation" value="${p.occupation || ''}" placeholder="Farmer, nurse, teacher..."></label>
      </div>
      <div class="list-block">
        <div class="list-head"><strong>Other names and name changes</strong>
          <span class="hint">Married names, a name from the old country, a changed name, what everyone called them...</span></div>
        ${listEditor('other_names', names)}
      </div>
      <div class="list-block">
        <div class="list-head"><strong>Places they lived</strong>
          <span class="hint">Add the street address if you know it. If not, just the town and a few words about it is great.</span></div>
        ${listEditor('residences', homes)}
      </div>
      <label>Life story and notes<textarea name="bio" rows="4" placeholder="Stories, memories, what they were like...">${p.bio || ''}</textarea></label>
    </details>`;
}

export function wireLiving(form) {
  const box = $('input[name=living]', form);
  const death = $('.death-fields', form);
  if (!box || !death) return;
  const sync = () => death.classList.toggle('dim', box.checked);
  let touched = false;
  box.addEventListener('change', () => {
    touched = true;
    sync();
  });
  // Picking a death date unticks "Still living". For someone new, a birthday
  // more than 110 years ago does too. Once you tick or untick it yourself, it
  // is left alone.
  const valueOf = (name) => $(`input[name="${name}"]`, form)?.value || '';
  const yearOf = (text) => Number((String(text).match(/\b(1[0-9]{3}|20[0-9]{2})\b/) || [])[1]) || null;
  const auto = () => {
    if (touched) return;
    const died = !!valueOf('death_date').trim();
    const born = yearOf(valueOf('birth_date'));
    const veryOld = born && born < new Date().getFullYear() - 110;
    if (box.dataset.auto === '1') box.checked = !died && !veryOld;
    else if (died) box.checked = false;
    sync();
  };
  for (const name of ['death_date', 'birth_date']) {
    $(`input[name="${name}"]`, form)?.addEventListener('change', auto);
  }
  $('input[name="death_place"]', form)?.addEventListener('change', () => {
    if (!touched && valueOf('death_place').trim() && box.checked) {
      box.checked = false;
      sync();
    }
  });
  sync();
}

export function wirePersonFields(form) {
  wireLiving(form);
  wireLists(form);
}

function personOnly(data) {
  const out = {};
  for (const k of PERSON_KEYS) if (k in data) out[k] = data[k];
  return out;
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
      wirePersonFields(form);
      $('[data-cancel]', el).onclick = close;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', form);
        busy(btn, true, 'Saving...');
        try {
          const data = personOnly(formData(form));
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

// Add or change one place someone lived. index is null for a new one.
export function residenceModal(person, index = null, { onSaved } = {}) {
  const list = [...(person.residences || [])];
  const current = index == null ? {} : list[index] || {};
  openModal({
    title: index == null ? `A place ${person.display_name} lived` : 'Change this place',
    body: html`<form class="form"><div class="one-home">${homeRow(current)}</div>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      const removeBtn = $('[data-remove-row]', form);
      if (index == null) removeBtn.remove();
      $('[data-cancel]', el).onclick = close;
      const submitBtn = $('button[type=submit]', form);
      const save = async (next, message, btn) => {
        if (btn?.disabled) return;
        if (btn) busy(btn, true, 'Saving...');
        try {
          await api.put(`/api/people/${person.id}`, { residences: next });
          close();
          toast(message, 'success');
          onSaved?.();
        } catch (err) {
          if (btn) busy(btn, false);
          showError(err);
        }
      };
      if (index != null) {
        removeBtn.onclick = () => save(list.filter((_, i) => i !== index), 'Place removed.', removeBtn);
      }
      form.onsubmit = async (e) => {
        e.preventDefault();
        const [home] = readRows(form);
        if (!home.place && !home.address && !home.note) return showError(new Error('Add a town, an address or a few words about the place.'));
        const next = [...list];
        if (index == null) next.push(home);
        else next[index] = home;
        await save(next, 'Saved.', submitBtn);
      };
    },
  });
}

/* ---------- How two people are linked ---------- */

export function guessFields(g = {}) {
  return html`<div class="guess-box">
    <label class="check"><input type="checkbox" name="guess" ${g.guess ? 'checked' : ''}><span>${icon('question')} This is a guess
      <span class="hint">Not sure this is where they fit? It shows with a "?" on the tree until someone knows for sure.</span></span></label>
    <label class="guess-note" ${g.guess ? '' : 'hidden'}>Why do you think so?
      <textarea name="guess_note" rows="3" placeholder="This is why I think they go here, but I'm not sure because...">${g.guess_note || ''}</textarea></label>
  </div>`;
}

function wireGuess(form) {
  const box = $('input[name=guess]', form);
  const note = $('.guess-note', form);
  if (!box || !note) return;
  box.addEventListener('change', () => {
    note.hidden = !box.checked;
    if (box.checked) $('textarea', note).focus({ preventScroll: true });
  });
}

const START_LABEL = { married: 'Wedding date', partner: 'When they got together', engaged: 'When they got engaged', unknown: 'Date' };
const PLACE_LABEL = { married: 'Where they married', partner: 'Where', engaged: 'Where', unknown: 'Where' };

export function partnershipFields(pt = {}) {
  const kind = pt.kind || 'married';
  return html`<div class="pt-fields">
    <fieldset><legend>How were they together?</legend>${seg('kind', PARTNER_KINDS, kind)}</fieldset>
    <div class="grid-2 pt-start">
      ${dateBox(START_LABEL[kind] || 'Date', 'start_date', pt.union_date || pt.start_date, { labelAttr: 'start-label' })}
      <div class="field"><span class="field-label" data-place-label>${PLACE_LABEL[kind] || 'Where'}</span>${placeField('start_place', pt.union_place || pt.start_place, { placeholder: 'Pick the town', title: 'Where' })}</div>
    </div>
    <fieldset><legend>Did it end?</legend>${seg('end_reason', END_CHOICES, pt.union_end_reason || pt.end_reason || '')}
      <span class="hint pt-switched" hidden></span></fieldset>
    <div class="pt-end">${dateBox('When it ended', 'end_date', pt.union_end || pt.end_date, { labelAttr: 'end-label' })}</div>
    <label>Notes about them as a couple<textarea name="notes" rows="2" placeholder="Anything worth knowing">${pt.union_notes || pt.notes || ''}</textarea></label>
  </div>`;
}

function wirePartnership(form) {
  const box = $('.pt-fields', form);
  if (!box) return;
  // Every way it can end is always there. Divorced or annulled means they were
  // married, so picking one of those switches "How were they together?" to
  // Married, and says so. Separated means they were a couple.
  const setKind = (value, why) => {
    const radio = $(`input[name=kind][value="${value}"]`, box);
    if (!radio || radio.checked) return;
    radio.checked = true;
    const note = $('.pt-switched', box);
    note.textContent = why;
    note.hidden = false;
  };
  box.addEventListener('change', (e) => {
    if (e.target.name !== 'end_reason') return;
    const kind = form.elements.kind?.value || 'married';
    const end = e.target.value;
    if ((end === 'divorced' || end === 'annulled') && kind !== 'married') {
      setKind('married', `Changed to "Married", since they ${end === 'divorced' ? 'divorced' : 'had it annulled'}.`);
    } else if (end === 'separated' && kind === 'coparents') {
      setKind('partner', 'Changed to "Together, not married", since they were a couple.');
    }
  });
  const sync = () => {
    const kind = form.elements.kind?.value || 'married';
    const end = form.elements.end_reason?.value || '';
    $('.pt-start', box).hidden = kind === 'coparents';
    $('[data-start-label]', box).textContent = START_LABEL[kind] || 'Date';
    $('[data-place-label]', box).textContent = PLACE_LABEL[kind] || 'Where';
    $('.pt-end', box).hidden = !end;
    $('[data-end-label]', box).textContent = end === 'death' ? 'When they died' : end === 'divorced' ? 'When they divorced' : 'When it ended';
  };
  box.addEventListener('change', sync);
  sync();
}

function partnershipData(data) {
  const out = {};
  for (const k of ['kind', 'start_date', 'start_place', 'end_reason', 'end_date', 'notes']) if (k in data) out[k] = data[k];
  return out;
}

const RELATIONS = {
  parent: 'parent',
  child: 'child',
  sibling: 'brother or sister',
  spouse: 'husband, wife or partner',
};

const firstYear = (text) => {
  const m = String(text || '').match(/\b(\d{4})\b/);
  return m ? Number(m[1]) : null;
};

// detail is the response of GET /api/people/:id
// mode: 'existing' starts on linking to someone already on the tree.
export function addRelativeModal(detail, { onSaved, relation: initialRelation = 'child', mode: initialMode = 'new' } = {}) {
  const p = detail.person;
  // Best guess for a new child's other parent: the most recent partner they are still with.
  // Exes and "not known" come after, so nobody gets an ex added as a parent by accident.
  const current = detail.partners.filter((sp) => !sp.union_end_reason).reverse();
  const ended = detail.partners.filter((sp) => sp.union_end_reason);
  const canSibling = detail.parents.some((x) => !x.link_kind || x.link_kind === 'birth' || x.link_kind === 'adopted');
  // Short name for the choices, so they read "Mylee-Jo's parent" and nobody
  // mixes up which way round it goes.
  const short = p.first_name || p.nickname || p.display_name;
  const owner = `${short}${/s$/i.test(short) ? "'" : "'s"}`;
  openModal({
    title: initialMode === 'existing' ? `Link ${p.display_name} to the tree` : `Add a relative of ${p.display_name}`,
    wide: true,
    body: html`<form class="form">
      <fieldset><legend>Who are you adding? They are...</legend><div class="seg seg-wrap">
        ${Object.entries(RELATIONS).map(([k, label]) => html`
          <label><input type="radio" name="relation" value="${k}" ${k === initialRelation ? 'checked' : ''} ${k === 'sibling' && !canSibling ? 'disabled' : ''}><span>${owner} ${label}</span></label>`)}
      </div>${!canSibling ? html`<span class="hint">To add a brother or sister, add a parent first.</span>` : ''}</fieldset>
      <div class="other-parent" hidden>
        <label>Other parent
          <select name="other_parent_id">
            ${current.map((sp) => html`<option value="${sp.id}">${sp.display_name}</option>`)}
            ${!current.length ? html`<option value="">Not known or not in the tree</option>` : ''}
            ${ended.map((sp) => html`<option value="${sp.id}">${sp.display_name} (${PARTNER_END_WORD[sp.union_end_reason] || 'ex'})</option>`)}
            ${current.length ? html`<option value="">Not known or not in the tree</option>` : ''}
          </select></label>
      </div>
      <fieldset><legend>Who is it?</legend><div class="seg">
        <label><input type="radio" name="mode" value="new" ${initialMode !== 'existing' ? 'checked' : ''}><span>Someone new</span></label>
        <label><input type="radio" name="mode" value="existing" ${initialMode === 'existing' ? 'checked' : ''}><span>Already on the tree</span></label>
      </div></fieldset>
      <div class="mode-existing" hidden><label>Find them<div class="existing-picker"></div></label></div>
      <div class="mode-new">${personFields({ last_name: p.last_name })}</div>
      <div class="rel-summary" aria-live="polite" hidden></div>
      <div class="form-section">
        <h3 class="form-section-title">How they're connected</h3>
        <div class="link-kind"><fieldset><legend>Parent and child by...</legend>${seg('link_kind', LINK_KINDS, 'birth')}</fieldset></div>
        <div class="rel-spouse" hidden>${partnershipFields({})}</div>
        ${guessFields()}
      </div>
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Add</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wirePersonFields(form);
      wirePartnership(form);
      wireGuess(form);
      $('[data-cancel]', el).onclick = close;
      let everyone = [];
      getPeopleList().then((list) => {
        everyone = list;
        summary();
      }).catch(() => {});
      const picker = personPicker($('.existing-picker', el), { exclude: [p.id], onPick: () => summary() });
      const RELATION_WORD = { parent: 'parent', child: 'child', sibling: 'brother or sister', spouse: 'husband, wife or partner' };
      // Spells out what will be saved, and catches the usual mix up of
      // picking "child" for someone older (or "parent" for someone younger).
      const summary = () => {
        const box = $('.rel-summary', form);
        const rel = form.elements.relation.value;
        const existing = form.elements.mode.value === 'existing';
        let name = '';
        let otherYear = null;
        if (existing) {
          const other = everyone.find((x) => x.id === picker.getIds()[0]);
          if (other) {
            name = other.full_name || other.display_name;
            otherYear = firstYear(other.life_span);
          }
        } else {
          name = [form.elements.first_name.value, form.elements.last_name.value].map((x) => x.trim()).filter(Boolean).join(' ');
          otherYear = firstYear(form.elements.birth_date?.value);
        }
        if (!name || !rel) {
          box.hidden = true;
          return;
        }
        const myYear = firstYear(p.birth_date) ?? firstYear(p.life_span);
        let warn = '';
        let flip = '';
        if (myYear && otherYear) {
          if (rel === 'child' && otherYear < myYear) {
            warn = `${name} was born before ${short}, so they're probably ${owner} parent, not child.`;
            flip = 'parent';
          } else if (rel === 'parent' && otherYear > myYear) {
            warn = `${name} was born after ${short}, so they're probably ${owner} child, not parent.`;
            flip = 'child';
          }
        }
        box.hidden = false;
        box.classList.toggle('is-warn', !!warn);
        setHTML(box, html`<div>${icon(warn ? 'question' : 'check')} <span>This adds <strong>${name}</strong> as <strong>${owner} ${RELATION_WORD[rel]}</strong>.</span></div>
          ${warn ? html`<p class="small">${warn}</p><button type="button" class="btn btn-small btn-soft" data-flip="${flip}">Make them ${owner} ${flip}</button>` : ''}`);
        const b = $('[data-flip]', box);
        if (b) {
          b.onclick = () => {
            const radio = form.querySelector(`input[name=relation][value="${b.dataset.flip}"]`);
            radio.checked = true;
            sync();
            summary();
          };
        }
      };
      form.addEventListener('input', (e) => {
        if (['first_name', 'last_name', 'birth_date'].includes(e.target.name)) summary();
      });
      const sync = () => {
        const rel = form.elements.relation.value;
        const existingMode = form.elements.mode.value === 'existing';
        $('.other-parent', form).hidden = !(rel === 'child' && detail.partners.length && !existingMode);
        $('.link-kind', form).hidden = rel === 'spouse' || rel === 'sibling';
        $('.rel-spouse', form).hidden = rel !== 'spouse';
        const existing = form.elements.mode.value === 'existing';
        $('.mode-existing', form).hidden = !existing;
        $('.mode-new', form).hidden = existing;
        const last = form.elements.last_name;
        if (rel === 'spouse' && last.value === p.last_name) last.value = '';
        if (rel !== 'spouse' && !last.value) last.value = p.last_name || '';
      };
      form.addEventListener('change', (e) => {
        if (e.target.name === 'relation' || e.target.name === 'mode') sync();
        summary();
      });
      sync();
      summary();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('button[type=submit]', form);
        const data = formData(form);
        const relation = data.relation;
        const link = { relation, guess: !!data.guess, guess_note: data.guess ? data.guess_note : '' };
        if (relation === 'parent' || relation === 'child') link.link_kind = data.link_kind;
        if (relation === 'child' && data.other_parent_id && data.mode !== 'existing') link.other_parent_id = data.other_parent_id;
        if (relation === 'spouse') Object.assign(link, partnershipData(data));
        busy(btn, true, 'Saving...');
        try {
          if (data.mode === 'existing') {
            const other = picker.getIds()[0];
            if (!other) throw new Error('Please choose a person from the list.');
            await api.post(`/api/people/${p.id}/relations`, { ...link, other_id: other });
          } else {
            await api.post('/api/people', { ...personOnly(data), ...link, relative_id: p.id });
          }
          invalidatePeople();
          close();
          toast(link.guess ? 'Added as a guess. It shows with a "?" on the tree.' : 'Relative added.', 'success');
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
    title: `Together with ${partner.display_name}`,
    body: html`<form class="form">
      ${partnershipFields(partner)}
      ${guessFields({ guess: partner.guess, guess_note: partner.guess_note })}
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wirePartnership(form);
      wireGuess(form);
      $('[data-cancel]', el).onclick = close;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const data = formData(form);
        try {
          await api.put(`/api/partnerships/${partner.partnership_id}`, {
            ...partnershipData(data), guess: !!data.guess, guess_note: data.guess ? data.guess_note : '',
          });
          close();
          toast('Saved.', 'success');
          onSaved?.();
        } catch (err) {
          showError(err);
        }
      };
    },
  });
}

// link: { parent, child } people (with display_name), kind, guess, guess_note
export function editParentLinkModal(link, { onSaved } = {}) {
  const { parent, child } = link;
  openModal({
    title: 'How they are related',
    body: html`<form class="form">
      <p><strong>${parent.display_name}</strong> is <strong>${child.display_name}</strong>'s parent...</p>
      <fieldset><legend>Parent and child by...</legend>${seg('link_kind', LINK_KINDS, link.kind || 'birth')}</fieldset>
      ${guessFields(link)}
      <div class="form-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div></form>`,
    onMount(el, close) {
      const form = $('form', el);
      wireGuess(form);
      $('[data-cancel]', el).onclick = close;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const data = formData(form);
        try {
          await api.put('/api/parent-links', {
            parent_id: parent.id, child_id: child.id, kind: data.link_kind, guess: !!data.guess, guess_note: data.guess ? data.guess_note : '',
          });
          close();
          toast('Saved.', 'success');
          onSaved?.();
        } catch (err) {
          showError(err);
        }
      };
    },
  });
}
