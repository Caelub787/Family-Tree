// "Add yourself to the tree": pick a relative who is already on it, say how you are
// related, fill in anyone in between, and the server adds everyone in one go.
import { api } from '../api.js';
import { loadSettings, me } from '../app.js';
import {
  html, setHTML, $, $$, avatar, showError, toast, busy, personPicker, getPeopleList, invalidatePeople, icon, raw, confirmDialog,
} from '../ui.js';
import { dateField } from '../datefield.js';
import { placeField } from '../placefield.js';

const RELS = [
  { key: 'parent', label: 'My mom or dad', steps: ['child'], who: [] },
  { key: 'grandparent', label: 'My grandparent', steps: ['child', 'child'], who: ['Your mom or dad'] },
  { key: 'great', label: 'My great grandparent', steps: ['child', 'child', 'child'], who: ['Your grandparent', 'Your mom or dad'] },
  { key: 'great2', label: 'My great great grandparent', steps: ['child', 'child', 'child', 'child'], who: ['Your great grandparent', 'Your grandparent', 'Your mom or dad'] },
  { key: 'sibling', label: 'My brother or sister', steps: ['sibling'], who: [] },
  { key: 'aunt', label: 'My aunt or uncle', steps: ['sibling', 'child'], who: ['Your mom or dad'] },
  { key: 'greataunt', label: 'My great aunt or uncle', steps: ['sibling', 'child', 'child'], who: ['Your grandparent', 'Your mom or dad'] },
  { key: 'cousin', label: 'My first cousin', steps: ['parent', 'sibling', 'child'], who: ['Your aunt or uncle', 'Your mom or dad'] },
  { key: 'partner', label: 'My husband, wife or partner', steps: ['partner'], who: [] },
  { key: 'child', label: 'My son or daughter', steps: ['parent'], who: [] },
  { key: 'grandchild', label: 'My grandchild', steps: ['parent', 'parent'], who: ['Your son or daughter'] },
  { key: 'niece', label: 'My niece or nephew', steps: ['parent', 'sibling'], who: ['Your brother or sister'] },
  { key: 'inlaw', label: 'My husband or wife\'s parent', steps: ['child', 'partner'], who: ['Your husband or wife'] },
  { key: 'custom', label: 'Something else', steps: ['child'], who: [], custom: true },
];

const REL_WORD = { child: 'child', parent: 'parent', sibling: 'brother or sister', partner: 'husband, wife or partner' };
const LIST_OF = { child: 'children', parent: 'parents', sibling: 'siblings', partner: 'partners' };
const STEP_NAMES = ['Already here?', 'Closest relative', 'How related', 'Fill in', 'Check'];
const STEP_INDEX = { start: 0, anchor: 1, relation: 2, chain: 3, review: 4 };

export async function render(app) {
  const user = me();
  const [mine, people] = await Promise.all([api.get('/api/me'), getPeopleList(true)]);
  const byId = new Map(people.map((p) => [p.id, p]));
  const details = new Map();
  const [first, ...rest] = String(user.display_name || '').trim().split(/\s+/);
  const myDefaults = () => ({ first_name: first || '', last_name: rest.join(' '), sex: 'U', birth_date: '', birth_place: '' });

  const st = { step: 'start', anchor: null, rel: null, nodes: [] };

  if (mine.person) {
    setHTML(app, html`<div class="wizard">
      <h1>You are already on the tree</h1>
      <p class="muted">Your account is linked to ${mine.person.full_name}. If that is the wrong person, you can unlink yourself on your page.</p>
      <div class="stack"><a class="btn btn-primary btn-block" href="#/?person=${mine.person.id}">Show me in the tree</a>
      <a class="btn btn-block" href="#/me">Go to my page</a></div></div>`);
    return null;
  }

  async function detail(id) {
    if (!details.has(id)) details.set(id, await api.get(`/api/people/${id}`));
    return details.get(id);
  }

  // Who each step hangs off: the anchor for the first, otherwise whoever was picked before (if they are already on the tree).
  function prevIdOf(i) {
    if (i === 0) return st.anchor.id;
    const prev = st.nodes[i - 1];
    return prev.choice === 'existing' ? prev.personId : null;
  }
  function nameOf(i) {
    if (i < 0) return st.anchor.display_name;
    const n = st.nodes[i];
    if (n.choice === 'existing') return byId.get(n.personId)?.display_name || 'them';
    const name = [n.person.first_name, n.person.last_name].filter(Boolean).join(' ');
    if (i === st.nodes.length - 1) return name ? `you (${name})` : 'you';
    if (n.person.first_name) return name;
    return n.who ? n.who.replace(/^Your/, 'your') : 'this person';
  }

  async function loadOptions() {
    for (let i = 0; i < st.nodes.length; i++) {
      const node = st.nodes[i];
      const prevId = prevIdOf(i);
      node.prevId = prevId;
      node.options = [];
      node.partners = [];
      node.full = false;
      if (prevId) {
        const d = await detail(prevId);
        node.options = d[LIST_OF[node.relation]] || [];
        node.partners = d.partners || [];
        node.full = node.relation === 'parent' && d.parents.length >= 2;
        if (i === st.nodes.length - 1) {
          node.options = node.options.filter((p) => (p.maybe_living ?? p.living) && !byId.get(p.id)?.has_account);
        }
      }
      if (node.choice === 'existing' && !node.options.some((o) => o.id === node.personId)) {
        node.choice = null;
        node.personId = null;
      }
      if (node.full && node.choice === 'new') node.choice = null;
      if (!node.options.length && !node.choice) node.choice = 'new';
    }
  }

  function bar() {
    const at = STEP_INDEX[st.step];
    return html`<div class="wizard-steps" aria-label="Step ${at + 1} of ${STEP_NAMES.length}">
      ${STEP_NAMES.map((_n, i) => html`<span class="${i <= at ? 'on' : ''}"></span>`)}</div>`;
  }

  function personChoice(p, on, attrs) {
    return html`${raw(`<button type="button" class="choice ${on ? 'on' : ''}" ${attrs}>`)}${avatar(p, 'sm')}
      <span class="row-text"><span class="row-title">${p.display_name || p.full_name}</span>
      <span class="row-sub">${[p.relationship && p.relationship !== 'you' ? `Your ${p.relationship}` : '', p.life_span].filter(Boolean).join(' · ')}</span></span>
      ${on ? icon('check') : ''}</button>`;
  }

  function newFields(node, i, isMe) {
    const p = node.person;
    return html`<div class="new-person form">
      <div class="grid-2">
        <label>First name<input data-field="first_name" value="${p.first_name}" autocomplete="off"></label>
        <label>Last name<input data-field="last_name" value="${p.last_name}" autocomplete="off"></label>
      </div>
      <fieldset><legend>Sex</legend><div class="seg">
        ${[['M', 'Male'], ['F', 'Female'], ['U', 'Not sure']].map(([v, l]) => html`<label><input type="radio" name="sex-${i}" data-field="sex" value="${v}" ${p.sex === v ? 'checked' : ''}><span>${l}</span></label>`)}
      </div></fieldset>
      <div class="grid-2">
        <div class="field"><span class="field-label">Birthday <span class="hint-inline">if you know it</span></span>${dateField('', p.birth_date, { field: 'birth_date', placeholder: 'Pick a birthday' })}</div>
        ${isMe ? html`<div class="field"><span class="field-label">Birth place</span>${placeField('', p.birth_place, { field: 'birth_place', placeholder: 'Pick where you were born', title: 'Where you were born' })}</div>` : ''}
      </div>
      ${!isMe ? html`<label class="check"><input type="checkbox" data-field="living" ${p.living ? 'checked' : ''}><span>Still living</span></label>` : ''}
      ${node.relation === 'child' && node.prevId && node.partners.length && node.choice === 'new' ? html`
        <label>Other parent<select data-field="other_parent_id">
          <option value="">Not on the tree or not sure</option>
          ${node.partners.map((sp) => html`<option value="${sp.id}" ${String(node.otherParentId) === String(sp.id) ? 'selected' : ''}>${sp.display_name}</option>`)}
        </select></label>` : ''}
    </div>`;
  }

  function chainNode(node, i) {
    const isMe = i === st.nodes.length - 1;
    const prevName = html`<span data-name-of="${i - 1}">${nameOf(i - 1)}</span>`;
    const label = isMe ? 'You' : node.who || `Person ${i + 1}`;
    const relSelect = st.rel.custom ? html`<label class="field">${prevName}'s...
        <select data-field="relation">${Object.entries(REL_WORD).map(([k, w]) => html`<option value="${k}" ${node.relation === k ? 'selected' : ''}>${w}</option>`)}</select></label>` : '';
    const heading = isMe
      ? (node.options.length ? html`Are you one of ${prevName}'s ${LIST_OF[node.relation] === 'siblings' ? 'brothers and sisters' : LIST_OF[node.relation]} already?` : 'Your details')
      : node.options.length ? html`Pick ${prevName}'s ${REL_WORD[node.relation]}, or add them` : html`Add ${prevName}'s ${REL_WORD[node.relation]}`;
    return html`
      <div class="chain-link"><span>${prevName}'s ${REL_WORD[node.relation]}</span></div>
      <div class="chain-node ${isMe ? 'me' : ''}" data-node="${i}">
        <div class="eyebrow">${label}</div>
        ${st.rel.custom && !isMe ? html`<button type="button" class="icon-btn remove-step" data-remove-step="${i}" aria-label="Remove this step">${icon('x')}</button>` : ''}
        ${relSelect}
        <h3>${heading}</h3>
        ${node.options.length ? html`<div class="choice-list">
          ${node.options.map((o) => personChoice(o, node.choice === 'existing' && node.personId === o.id, `data-pick="${o.id}"`))}
          ${node.full ? html`<p class="hint">${prevName} already has two parents on the tree, so pick one of them.</p>`
            : html`<button type="button" class="choice choice-new ${node.choice === 'new' ? 'on' : ''}" data-new>${icon('plus')} ${isMe ? 'No, add me as someone new' : 'Someone not on the tree yet'}</button>`}
        </div>` : ''}
        ${node.choice === 'new' ? newFields(node, i, isMe) : ''}
        ${node.relation === 'sibling' && node.choice === 'new' && node.prevId && !(details.get(node.prevId)?.parents.length)
          ? html`<p class="hint">${prevName} has no parents on the tree yet, so we will add an "Unknown" parent to join you up. Anyone can fill them in later.</p>` : ''}
      </div>`;
  }

  async function draw() {
    if (st.step === 'chain') await loadOptions();
    let body;
    if (st.step === 'start') body = startStep();
    else if (st.step === 'anchor') body = anchorStep();
    else if (st.step === 'relation') body = relationStep();
    else if (st.step === 'chain') body = chainStep();
    else body = reviewStep();
    setHTML(app, html`<div class="wizard">${bar()}${body}</div>`);
    wire();
  }

  function startStep() {
    if (!people.length) {
      st.nodes = [{ relation: null, choice: 'new', person: myDefaults() }];
      return html`<h1>Start the tree with you</h1>
        <p class="muted">The tree is empty, so you will be the first person on it. Then you can add your parents, grandparents and everyone else from your card.</p>
        <div class="chain-node me" data-node="0"><div class="eyebrow">You</div>${newFields({ ...st.nodes[0], relation: null }, 0, true)}</div>
        <div class="form-actions"><button class="btn btn-clay btn-big btn-block" id="first-go">Put me on the tree</button></div>`;
    }
    return html`
      <h1>Let's put you on the tree</h1>
      <p class="muted">First, are you already on it? Someone in the family may have added you before.</p>
      ${mine.suggestions.length ? html`<h3>Is one of these you?</h3>
        <div class="choice-list">${mine.suggestions.map((p) => personChoice(p, false, `data-claim="${p.id}"`))}</div>` : ''}
      <label class="field" style="margin-top:14px">Search for yourself<div id="self-picker"></div>
        <span class="hint">Not showing up? Try just your first name. You might be on the tree under a maiden or married name.</span></label>
      <div class="form-actions"><button class="btn btn-clay btn-big btn-block" id="not-yet">I'm not on it yet</button></div>`;
  }

  function anchorStep() {
    return html`
      <h1>Who is your closest relative on the tree?</h1>
      <p class="muted">Pick the closest family member who is already on it. A parent or grandparent is best, but anyone works.</p>
      <div id="anchor-picker"></div>
      ${st.anchor ? html`<div class="choice-list">${personChoice(st.anchor, true, '')}</div>` : ''}
      <div class="form-actions">
        <button class="btn" data-back="start">Back</button>
        <button class="btn btn-primary" id="anchor-next" ${st.anchor ? '' : 'disabled'}>Next</button>
      </div>`;
  }

  function relationStep() {
    return html`
      <h1>How are you related to ${st.anchor.display_name}?</h1>
      <p class="muted">${st.anchor.display_name} is...</p>
      <div class="rel-options">
        ${RELS.map((r) => html`<button type="button" class="rel-option ${r.custom ? 'wide' : ''} ${st.rel?.key === r.key ? 'on' : ''}" data-rel="${r.key}">${r.label}</button>`)}
      </div>
      <div class="form-actions"><button class="btn" data-back="anchor">Back</button></div>`;
  }

  function chainStep() {
    return html`
      <h1>Fill in the gaps</h1>
      <p class="muted">${st.nodes.length > 1
        ? 'Here is how you connect. For each person, pick them if they are already on the tree, or add them.'
        : 'Almost there. Check your details below.'}</p>
      <div class="chain">
        <div class="chain-node anchor"><div class="eyebrow">On the tree</div>
          <div class="choice-list" style="margin:0">${personChoice(st.anchor, false, 'disabled')}</div></div>
        ${st.nodes.map((n, i) => chainNode(n, i))}
      </div>
      ${st.rel.custom ? html`<button type="button" class="btn btn-block" id="add-step" style="margin-top:12px" ${st.nodes.length >= 8 ? 'disabled' : ''}>${icon('plus')} Add someone in between</button>` : ''}
      <div class="form-actions">
        <button class="btn" data-back="relation">Back</button>
        <button class="btn btn-primary" id="chain-next">Next</button>
      </div>`;
  }

  function reviewStep() {
    const lines = st.nodes.map((n, i) => {
      const isMe = i === st.nodes.length - 1;
      const prev = nameOf(i - 1);
      if (n.choice === 'existing') {
        const name = byId.get(n.personId)?.display_name;
        return isMe ? html`<li>You are <strong>${name}</strong>, ${prev}'s ${REL_WORD[n.relation]}.</li>`
          : html`<li><strong>${name}</strong> is already on the tree.</li>`;
      }
      const name = [n.person.first_name, n.person.last_name].filter(Boolean).join(' ');
      const other = n.otherParentId ? byId.get(Number(n.otherParentId))?.display_name : '';
      return html`<li>Add ${isMe ? html`<strong>you</strong> (${name})` : html`<strong>${name}</strong>`} as ${prev}${other ? html` and ${other}` : ''}'s ${REL_WORD[n.relation]}.</li>`;
    });
    return html`
      <h1>Does this look right?</h1>
      <div class="card"><ul class="plain-list">${lines}</ul></div>
      <p class="muted small">You can fix names and dates later from anyone's page. People you add can be changed by you and by editors.</p>
      <div class="form-actions">
        <button class="btn" data-back="chain">Back</button>
        <button class="btn btn-clay btn-big" id="place-go">Put me on the tree</button>
      </div>`;
  }

  function stepsPayload() {
    return st.nodes.map((n) => (n.choice === 'existing'
      ? { relation: n.relation, person_id: n.personId }
      : { relation: n.relation, person: { ...n.person }, other_parent_id: n.otherParentId || undefined }));
  }

  async function finish(btn, body) {
    busy(btn, true, 'Adding you...');
    try {
      const result = await api.post('/api/me/place', body);
      await loadSettings();
      invalidatePeople();
      sessionStorage.setItem('tree-main', String(result.person_id));
      toast('Welcome to the tree!', 'success', 5000);
      location.hash = `#/?person=${result.person_id}`;
    } catch (err) {
      showError(err);
      busy(btn, false);
    }
  }

  async function claim(id) {
    const p = byId.get(id);
    try {
      await api.post('/api/me/claim', { person_id: id });
      await loadSettings();
      invalidatePeople();
      sessionStorage.setItem('tree-main', String(id));
      toast(`Welcome! You are on the tree as ${p?.display_name || 'yourself'}.`, 'success', 5000);
      location.hash = `#/?person=${id}`;
    } catch (err) {
      showError(err);
    }
  }

  function wire() {
    const root = $('.wizard', app);
    $$('[data-back]', root).forEach((b) => {
      b.onclick = () => {
        st.step = b.dataset.back;
        draw();
      };
    });

    // Keep typed values as people type, so redrawing never loses them.
    const onField = (e) => {
      const el = e.target;
      const field = el.dataset?.field;
      const nodeEl = el.closest('[data-node]');
      if (!field || !nodeEl) return;
      const node = st.nodes[Number(nodeEl.dataset.node)];
      if (field === 'relation') {
        node.relation = el.value;
        node.choice = null;
        node.personId = null;
        draw();
      } else if (field === 'other_parent_id') node.otherParentId = el.value;
      else if (el.type === 'checkbox') node.person[field] = el.checked;
      else if (el.type === 'radio') {
        if (el.checked) node.person[field] = el.value;
      } else node.person[field] = el.value;
      if (field === 'first_name' || field === 'last_name') {
        const idx = Number(nodeEl.dataset.node);
        $$(`[data-name-of="${idx}"]`, root).forEach((span) => {
          span.textContent = nameOf(idx);
        });
      }
    };
    root.addEventListener('input', onField);
    root.addEventListener('change', onField);

    if (st.step === 'start') {
      const firstGo = $('#first-go', root);
      if (firstGo) {
        firstGo.onclick = () => {
          const n = st.nodes[0];
          if (!n.person.first_name && !n.person.last_name) return showError(new Error('Please enter your name.'));
          finish(firstGo, { steps: [{ person: { ...n.person } }] });
        };
        return;
      }
      $$('[data-claim]', root).forEach((b) => {
        b.onclick = () => claim(Number(b.dataset.claim));
      });
      personPicker($('#self-picker', root), {
        placeholder: 'Type your name...',
        // Anyone who could be living, even if marked as passed away by mistake.
        // People someone already signed in as show too, so it's clear why they can't be picked.
        filter: (p) => p.maybe_living ?? p.living,
        note: (p) => (p.has_account ? 'Someone already signed in as them' : ''),
        emptyText: 'No living people on the tree yet.',
        onPick: async (id) => {
          const p = byId.get(id);
          if (p.has_account) {
            showError(new Error(`Someone already signed in as ${p.display_name}. If that wasn't you, a family editor can unlink it in Settings, under Family accounts.`));
            return;
          }
          if (await confirmDialog(`Are you ${p.full_name}?`, { okText: 'Yes, that is me', title: 'Is this you?' })) claim(id);
        },
      });
      $('#not-yet', root).onclick = () => {
        st.step = 'anchor';
        draw();
      };
    }

    if (st.step === 'anchor') {
      personPicker($('#anchor-picker', root), {
        placeholder: 'Type their name...',
        onPick: (id) => {
          const p = byId.get(id);
          if (st.anchor?.id !== id) st.rel = null;
          st.anchor = p;
          draw();
        },
      });
      $('#anchor-next', root).onclick = () => {
        st.step = 'relation';
        draw();
      };
    }

    if (st.step === 'relation') {
      $$('[data-rel]', root).forEach((b) => {
        b.onclick = () => {
          const rel = RELS.find((r) => r.key === b.dataset.rel);
          if (st.rel?.key !== rel.key || !st.nodes.length) {
            st.rel = rel;
            st.nodes = rel.steps.map((relation, i) => {
              const isMe = i === rel.steps.length - 1;
              return {
                relation,
                who: rel.who[i] || null,
                choice: null,
                personId: null,
                otherParentId: '',
                // Living is the safer guess for close family: it keeps their details private until someone says otherwise.
                person: isMe ? myDefaults() : {
                  first_name: '', last_name: relation === 'partner' ? '' : st.anchor.last_name || '', sex: 'U', birth_date: '',
                  living: !/grandparent/.test(rel.who[i] || ''),
                },
              };
            });
          }
          st.step = 'chain';
          draw();
        };
      });
    }

    if (st.step === 'chain') {
      $$('[data-node]', root).forEach((nodeEl) => {
        const node = st.nodes[Number(nodeEl.dataset.node)];
        $$('[data-pick]', nodeEl).forEach((b) => {
          b.onclick = () => {
            node.choice = 'existing';
            node.personId = Number(b.dataset.pick);
            draw();
          };
        });
        const nb = $('[data-new]', nodeEl);
        if (nb) {
          nb.onclick = () => {
            node.choice = 'new';
            node.personId = null;
            draw();
          };
        }
      });
      $$('[data-remove-step]', root).forEach((b) => {
        b.onclick = () => {
          st.nodes.splice(Number(b.dataset.removeStep), 1);
          draw();
        };
      });
      const addStep = $('#add-step', root);
      if (addStep) {
        addStep.onclick = () => {
          st.nodes.splice(st.nodes.length - 1, 0, {
            relation: 'child', who: null, choice: null, personId: null, otherParentId: '',
            person: { first_name: '', last_name: '', sex: 'U', birth_date: '', living: true },
          });
          draw();
        };
      }
      $('#chain-next', root).onclick = () => {
        for (let i = 0; i < st.nodes.length; i++) {
          const n = st.nodes[i];
          const isMe = i === st.nodes.length - 1;
          if (!n.choice) {
            showError(new Error(isMe ? 'Pick yourself from the list, or add yourself as someone new.' : `Pick ${n.who ? n.who.toLowerCase() : 'each person'} from the list, or add them.`));
            $(`[data-node="${i}"]`, root)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
          if (n.choice === 'new' && !n.person.first_name.trim() && !n.person.last_name.trim()) {
            showError(new Error(isMe ? 'Please enter your name.' : 'Please give everyone a name. If you do not know it, put what you call them, like Grandpa.'));
            $(`[data-node="${i}"] input`, root)?.focus();
            return;
          }
        }
        st.step = 'review';
        draw();
      };
    }

    if (st.step === 'review') {
      const go = $('#place-go', root);
      go.onclick = () => finish(go, { anchor_id: st.anchor.id, steps: stepsPayload() });
    }
  }

  await draw();
  return null;
}

