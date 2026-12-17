import { api, uploadWithProgress } from '../api.js';
import { state, loadSettings } from '../app.js';
import { html, setHTML, $, formData, showError, toast, plural, invalidatePeople } from '../ui.js';

export async function render(app) {
  const s = state.settings;
  const ai = await api.get('/api/ai/status').catch(() => ({ enabled: false }));
  const active = Object.values(ai.active || {}).reduce((n, x) => n + x.queued + x.running, 0);
  setHTML(app, html`
    <div class="page narrow settings-page">
      <h1>Settings</h1>

      <section class="card-box">
        <h2>Website</h2>
        <form class="form" id="site-form">
          <label>Name of the site<input name="site_title" value="${s.site_title}"></label>
          <label>Welcome message<textarea name="site_intro" rows="4" placeholder="A few words shown when the tree is empty, for example who started this archive and why.">${s.site_intro || ''}</textarea></label>
          <div class="form-actions left"><button class="btn btn-primary">Save</button></div>
        </form>
        <p class="muted small">${plural(s.counts.people, 'person', 'people')} and ${plural(s.counts.documents, 'document')} in the archive.
          To choose which person the tree opens on, go to their page and click "Make home person".</p>
      </section>

      <section class="card-box">
        <h2>AI helper</h2>
        ${ai.enabled
          ? html`<p>The AI is turned on${ai.model ? html` (model <code>${ai.model}</code>)` : ''}.
              ${active ? html`It is working on ${plural(active, 'task')} right now.` : ''}</p>
            ${ai.unread_documents ? html`<p>${plural(ai.unread_documents, 'document has', 'documents have')} not been read yet.
              <button class="btn btn-small" id="read-all">Have the AI read them all</button></p>` : html`<p class="muted small">Every document has been read.</p>`}
            <p class="muted small">Costs are charged to your Anthropic account. Reading a document is usually a few cents.
              Researching a person online is usually under a dollar.</p>`
          : html`<p>The AI is turned off. To turn it on, create an API key at <a href="https://console.anthropic.com" target="_blank" rel="noopener">console.anthropic.com</a>,
              then in Render open this site, go to Environment, and add <code>ANTHROPIC_API_KEY</code> with your key. The site restarts by itself.</p>`}
      </section>

      <section class="card-box">
        <h2>Bring in a family tree file (GEDCOM)</h2>
        <p class="muted small">If a relative has a tree on Ancestry, FamilySearch, MyHeritage or another program, export it as a GEDCOM (.ged) file and add it here.
          Everyone in the file is added as new people, so it is best done once, near the start.</p>
        <form class="form inline-form" id="ged-form">
          <input type="file" name="file" accept=".ged,.gedcom,text/plain" required>
          <button class="btn">Import</button>
        </form>
        <p><a href="/api/export/family.ged">Download the tree as a GEDCOM file</a>
          <span class="muted small">(works with Ancestry, FamilySearch and most family tree programs)</span></p>
      </section>

      <section class="card-box">
        <h2>Backup</h2>
        <p>Download everything (the tree, all the documents, transcriptions and notes) as one zip file. Do this now and then and keep a copy
          somewhere safe, like a USB stick or Google Drive.</p>
        <a class="btn" href="/api/export/backup.zip">Download full backup</a>
      </section>

      <section class="card-box">
        <h2>Passwords and privacy</h2>
        <ul class="plain-list small">
          <li>Family editors sign in with the <strong>EDIT_PASSWORD</strong> set in Render.</li>
          <li>${s.site_password_on
            ? html`The whole site is private. Visitors need the <strong>SITE_PASSWORD</strong> to look at anything.`
            : html`Anyone with the link can look at the tree and documents. To make the site private, add a <strong>SITE_PASSWORD</strong> in Render.`}</li>
          <li>People marked "Still living" only show their name to visitors. Documents marked "Private" only show to editors.</li>
          <li>To change a password, change it in Render. Everyone gets signed out and signs in again with the new one.</li>
        </ul>
      </section>
    </div>`);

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
  $('#ged-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await uploadWithProgress('/api/import/gedcom', fd);
      invalidatePeople();
      sessionStorage.removeItem('tree-main');
      await loadSettings();
      toast(`Added ${plural(r.people, 'person', 'people')} from the file.`, 'success', 6000);
      e.target.reset();
    } catch (err) {
      showError(err);
    }
  };
  const readAll = $('#read-all');
  if (readAll) {
    readAll.onclick = async () => {
      try {
        const { queued } = await api.post('/api/ai/read-all');
        toast(`The AI is reading ${plural(queued, 'document')} in the background.`, 'success');
        readAll.disabled = true;
      } catch (err) {
        showError(err);
      }
    };
  }
}
