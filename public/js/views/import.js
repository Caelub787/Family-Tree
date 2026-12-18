// Bring in family tree files (from Ancestry and the like), then tidy up what
// came in: people who might be on the tree twice, and groups of people who
// aren't linked to the main tree yet.
import { api, uploadWithProgress } from '../api.js';
import { loadSettings } from '../app.js';
import {
  html, setHTML, $, $$, avatar, plural, icon, showError, toast, busy, invalidatePeople, fileSize, actionSheet,
} from '../ui.js';
import { addRelativeModal } from '../forms.js';
import { pairHtml, joinSuggestion } from '../doubles.js';

// Some phones grey out .ged files when the picker is told to only show them.
const fine = () => window.matchMedia('(pointer: fine)').matches;

async function looksLikeTree(file) {
  try {
    // Strip the zero bytes so files saved as UTF-16 read too.
    const head = (await file.slice(0, 600).text()).replace(/\u0000/g, '');
    return /0\s+HEAD/.test(head.slice(0, 120));
  } catch {
    return true;
  }
}

export async function render(app, { query }) {
  let files = [];
  let result = null;
  let review = await api.get('/api/import/review');

  const reload = async () => {
    review = await api.get('/api/import/review');
    draw();
  };

  function fileReport(f) {
    const bits = [];
    if (f.added) bits.push(`${f.added} new`);
    if (f.linked) bits.push(`${f.linked} matched to people already here`);
    if (f.again) bits.push(`${f.again} updated from last time`);
    return html`<li>
      <strong>${f.tree}</strong>${f.tree !== f.file ? html` <span class="muted small">${f.file}</span>` : ''}
      <div class="small">${plural(f.people, 'person', 'people')} in the file: ${bits.join(', ') || 'nothing new'}.</div>
      ${f.linked_names?.length ? html`<div class="muted small">Matched: ${f.linked_names.join(', ')}${f.linked > f.linked_names.length ? ` and ${f.linked - f.linked_names.length} more` : ''}.</div>` : ''}
      ${f.maybe ? html`<div class="small">${plural(f.maybe, 'person', 'people')} might be someone already here. Check below.</div>` : ''}
      ${f.skipped ? html`<div class="muted small">${plural(f.skipped, 'link was', 'links were')} left out because they didn't fit (like a third parent).</div>` : ''}
    </li>`;
  }

  function draw() {
    const { suggestions, open, islands, sources } = review;
    setHTML(app, html`
      <div class="page narrow import-page">
        <div class="page-head"><h1>Family tree files</h1></div>
        <p class="muted">Bring in trees from Ancestry, FamilySearch, MyHeritage or any family tree program. You can add a few files at once.
          People who are already here get matched up instead of added twice, and their families get linked together.</p>

        ${result ? html`<section class="card notice-success result-card">
          <h2>${icon('check')} Brought in</h2>
          <ul class="result-list">${result.files.map(fileReport)}</ul>
          <div class="action-row">
            <a class="btn btn-small" href="#/">${icon('tree')} See the tree</a>
            ${open ? html`<a class="btn btn-small btn-soft" href="#/import#maybe" data-jump="maybe">Check ${plural(open, 'possible match', 'possible matches')}</a>` : ''}
            <button class="btn btn-small btn-ghost" data-act="clear-result">${icon('x')} Hide this</button>
          </div>
        </section>` : ''}

        <section class="card">
          <h2>Add tree files</h2>
          <div class="dropzone" id="ged-drop">
            <label class="big-choice">
              <input type="file" id="ged-input" multiple accept="${fine() ? '.ged,.gedcom' : ''}">
              ${icon('upload')}<span>Choose .ged files</span><span class="small">One or more<span class="drop-text">, or drop them here</span></span>
            </label>
          </div>
          <ul class="ged-list" id="ged-list"></ul>
          <button class="btn btn-primary btn-block" id="ged-go" disabled>Pick some files first</button>
          <div id="ged-progress" class="muted small"></div>
          <details class="more how-to">
            <summary>How to get the file from Ancestry</summary>
            <ol class="steps">
              <li>Sign in at ancestry.com on a computer. The Ancestry phone app can't do this part.</li>
              <li>Open the tree, click the tree's name at the top left, and choose <strong>Tree settings</strong>.</li>
              <li>On the right, under <strong>Manage your tree</strong>, click <strong>Export tree</strong>.</li>
              <li>When it's ready, click <strong>Download your GEDCOM file</strong>. That's the .ged file to add here.</li>
            </ol>
            <p class="small">Only the person who owns a tree can export it, so for a relative's tree, ask them to do these steps and send you the file.
              Photos and records saved on Ancestry don't come along in the file. Download the ones you want and add them in the archive.</p>
            <p class="small">FamilySearch, MyHeritage and most programs have an "Export to GEDCOM" option too. If you get a .zip, open it and add the .ged file inside.</p>
          </details>
        </section>

        <section class="card" id="maybe">
          <h2>Might be the same person ${open ? html`<span class="count">${open}</span>` : ''}</h2>
          ${suggestions.length ? html`
            <p class="muted small">These look alike, but we weren't sure enough to match them up. If they're the same person, join them and everything from both ends up in one place.</p>
            <div class="match-list">${suggestions.map((s) => html`<div class="match" data-sug="${s.id}">
              ${pairHtml(s.person, s.other, s.reasons)}
              <div class="match-actions">
                <button class="btn btn-small" data-no="${s.id}">Not the same</button>
                <button class="btn btn-small btn-primary" data-yes="${s.id}">${icon('check')} Same person, join them</button>
              </div>
            </div>`)}</div>
            ${open > suggestions.length ? html`<p class="muted small">Showing the closest ${suggestions.length}. More show up as you go.</p>` : ''}`
            : html`<p class="muted small">Nothing to check right now.</p>`}
          <div class="check-tree">
            <button class="btn btn-small btn-soft" data-act="check-tree">${icon('search')} Look for doubles on the whole tree</button>
            <span class="hint">Finds people who might be on the tree twice, like someone added by hand and again from a file.</span>
          </div>
        </section>

        <section class="card" id="islands">
          <h2>Not linked to the tree yet ${islands.total ? html`<span class="count">${islands.total}</span>` : ''}</h2>
          ${islands.groups.length ? html`
            <p class="muted small">These people aren't connected to the main tree (${plural(islands.main, 'person', 'people')}) by any parent, child or partner.
              If you know where they fit, link one of them and the rest of their group comes along.</p>
            <div class="island-list">${islands.groups.map((g, i) => html`<div class="island">
              <div class="island-people">${g.people.map((p) => html`<a class="island-person" href="#/person/${p.id}">${avatar(p, 'xs')}<span>${p.display_name}<span class="muted small">${p.life_span ? ` ${p.life_span}` : ''}</span></span></a>`)}
                ${g.size > g.people.length ? html`<span class="muted small">and ${g.size - g.people.length} more</span>` : ''}</div>
              <button class="btn btn-small" data-island="${i}">${icon('link')} Link to the tree</button>
            </div>`)}</div>
            ${islands.total > islands.groups.length ? html`<p class="muted small">Showing the biggest ${islands.groups.length} groups.</p>` : ''}`
            : html`<p class="muted small">Everyone is connected to the main tree.</p>`}
        </section>

        <section class="card">
          <h2>Files brought in before</h2>
          ${sources.length ? html`<ul class="source-list">${sources.map((s) => html`<li><span>${s.file_name || 'A tree file'}</span>
            <span class="muted small">${plural(s.people, 'person', 'people')}</span></li>`)}</ul>
            <p class="muted small">Bringing in a newer copy of the same tree updates those people instead of adding them again.</p>`
            : html`<p class="muted small">None yet.</p>`}
          <p class="small"><a href="/api/export/family.ged">${icon('download')} Download this tree as a .ged file</a></p>
        </section>
      </div>`);
    wire();
    drawFiles();
  }

  function drawFiles() {
    const list = $('#ged-list');
    const go = $('#ged-go');
    if (!list) return;
    setHTML(list, files.map((f, i) => html`<li class="${f.bad ? 'bad' : ''}">
      ${icon(f.bad ? 'x' : 'tree')}<span class="ged-name">${f.file.name}<span class="muted small">${f.bad ? "This doesn't look like a family tree file, so it will be skipped." : fileSize(f.file.size)}</span></span>
      <button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove">${icon('x')}</button></li>`));
    $$('[data-remove]', list).forEach((b) => {
      b.onclick = () => {
        files.splice(Number(b.dataset.remove), 1);
        drawFiles();
      };
    });
    const good = files.filter((f) => !f.bad).length;
    go.disabled = !good;
    go.textContent = good ? `Bring in ${plural(good, 'file')}` : 'Pick some files first';
  }

  async function addFiles(list) {
    for (const file of list) {
      if (files.some((f) => f.file.name === file.name && f.file.size === file.size)) continue;
      if (file.size > 40 * 1024 * 1024) {
        toast(`${file.name} is too big (40 MB at most).`, 'error');
        continue;
      }
      files.push({ file, bad: !(await looksLikeTree(file)) });
    }
    if (files.length > 10) {
      files = files.slice(0, 10);
      toast('Ten files at a time, please. Add the rest after.', 'info');
    }
    drawFiles();
  }

  async function bringIn() {
    const go = $('#ged-go');
    const good = files.filter((f) => !f.bad);
    if (!good.length || go.disabled) return;
    const fd = new FormData();
    for (const f of good) fd.append('files', f.file, f.file.name);
    busy(go, true, 'Sending...');
    const progress = $('#ged-progress');
    try {
      const r = await uploadWithProgress('/api/import/gedcom', fd, (x) => {
        go.textContent = x < 1 ? `Sending... ${Math.round(x * 100)}%` : 'Matching people...';
        if (x >= 1) progress.textContent = 'Checking everyone against the people already here. Big trees can take a minute.';
      });
      files = [];
      result = r;
      invalidatePeople();
      sessionStorage.removeItem('tree-main');
      await loadSettings().catch(() => {});
      await reload();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showError(err);
      busy(go, false);
      progress.textContent = '';
    }
  }

  function wire() {
    $('#ged-input').onchange = (e) => {
      addFiles([...e.target.files]);
      e.target.value = '';
    };
    const drop = $('#ged-drop');
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      addFiles([...(e.dataTransfer?.files || [])]);
    });
    $('#ged-go').onclick = bringIn;
    $('[data-act=clear-result]')?.addEventListener('click', () => {
      result = null;
      draw();
    });
    $('[data-jump=maybe]')?.addEventListener('click', (e) => {
      e.preventDefault();
      $('#maybe')?.scrollIntoView({ behavior: 'smooth' });
    });

    // Possible matches.
    const gone = (id) => {
      const el = $(`.match[data-sug="${id}"]`);
      el?.classList.add('done');
      setTimeout(() => reload().catch(showError), 250);
    };
    $$('[data-yes]').forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await joinSuggestion(Number(b.dataset.yes));
          if (r) gone(b.dataset.yes);
        } catch (err) {
          showError(err);
        }
      };
    });
    $$('[data-no]').forEach((b) => {
      b.onclick = async () => {
        busy(b, true, 'Saving...');
        try {
          await api.post(`/api/merge-suggestions/${b.dataset.no}/dismiss`);
          gone(b.dataset.no);
        } catch (err) {
          showError(err);
          busy(b, false);
        }
      };
    });
    $('[data-act=check-tree]').onclick = async (e) => {
      const btn = e.currentTarget;
      busy(btn, true, 'Looking...');
      try {
        const r = await api.post('/api/import/check-tree');
        toast(r.added ? `Found ${plural(r.added, 'possible double')} to check.` : 'No new doubles found.', r.added ? 'success' : 'info', 5000);
        await reload();
        if (r.added) $('#maybe')?.scrollIntoView({ behavior: 'smooth' });
      } catch (err) {
        showError(err);
        busy(btn, false);
      }
    };

    // Groups not linked yet.
    $$('[data-island]').forEach((b) => {
      b.onclick = () => {
        const g = review.islands.groups[Number(b.dataset.island)];
        const link = async (id) => {
          try {
            const detail = await api.get(`/api/people/${id}`);
            addRelativeModal(detail, { mode: 'existing', onSaved: () => reload().catch(showError) });
          } catch (err) {
            showError(err);
          }
        };
        if (g.people.length === 1) return link(g.people[0].id);
        actionSheet('Who do you know how to link?', g.people.map((p) => ({
          icon: 'user', title: p.display_name, sub: p.life_span || '', onClick: () => link(p.id),
        })));
      };
    });
  }

  draw();
  if (query.get('show') === 'maybe' || location.hash.includes('#maybe')) $('#maybe')?.scrollIntoView();
}
