import { api, watchJob } from '../api.js';
import { isEditor, canChat, aiReady } from '../app.js';
import { html, setHTML, $, $$, renderRichText, showError, plural } from '../ui.js';

const KEY = 'assistant-chat';
let controller = null;

const SUGGESTIONS = [
  'What do our documents tell us about where the family came from?',
  'Who in the tree is missing birth or death dates, and where could we find them?',
  'Look online for an obituary or grave for our oldest ancestor.',
  'Make a short timeline of the family from the documents.',
  'Which documents mention a place we have not put in the tree yet?',
];

function loadChat() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}

function saveChat(messages) {
  sessionStorage.setItem(KEY, JSON.stringify(messages.slice(-40)));
}

export async function render(app) {
  if (!canChat()) {
    setHTML(app, html`<div class="page narrow"><h1>Ask the AI</h1>
      <div class="notice">${aiReady() ? html`Please <a href="#/login">sign in as a family editor</a> to use the assistant.`
        : 'The AI assistant is not set up on this site yet. Add an ANTHROPIC_API_KEY in the Render settings to turn it on.'}</div></div>`);
    return;
  }
  let messages = loadChat();
  setHTML(app, html`
    <div class="chat-page">
      <div class="chat-head">
        <div>
          <h1>Ask the AI about the family</h1>
          <p class="muted small">It can read every document in the archive, look things up in the tree, and search the web for records we do not have yet.
            ${isEditor() ? 'Records it finds online are saved on the person\'s page for you to review.' : ''} It can make mistakes, so check anything important.</p>
        </div>
        <button class="btn btn-small btn-ghost" id="clear-chat">Start over</button>
      </div>
      <div class="chat-log" id="chat-log"></div>
      <form class="chat-input" id="chat-form">
        <textarea name="q" rows="2" placeholder="Ask anything, for example: What do we know about Great Grandma's parents?" required></textarea>
        <button class="btn btn-primary" id="send-btn">Ask</button>
      </form>
    </div>`);

  const log = $('#chat-log');
  const draw = (pending) => {
    setHTML(log, html`
      ${!messages.length ? html`<div class="chat-empty">
        <p>Try one of these:</p>
        <div class="suggestions">${SUGGESTIONS.map((s) => html`<button class="suggestion" type="button">${s}</button>`)}</div>
      </div>` : ''}
      ${messages.map((m) => html`<div class="msg msg-${m.role}">
        <div class="msg-body">${m.role === 'assistant' ? renderRichText(m.content) : m.content}</div>
        ${m.saved?.length ? html`<div class="msg-saved">Saved ${plural(m.saved.length, 'possible record')}:
          ${m.saved.map((s) => html`<a href="#/person/${s.person_id}#leads">${s.title}</a>`)}</div>` : ''}
      </div>`)}
      ${pending ? html`<div class="msg msg-assistant msg-pending"><div class="msg-body">
        <span class="spinner"></span> ${pending.length ? pending[pending.length - 1].text : 'Thinking...'}
        ${pending.length > 1 ? html`<details class="steps"><summary>${plural(pending.length, 'step')} so far</summary>
          <ul>${pending.map((p) => html`<li>${p.text}</li>`)}</ul></details>` : ''}
      </div></div>` : ''}`);
    $$('.suggestion', log).forEach((b) => {
      b.onclick = () => {
        $('#chat-form').elements.q.value = b.textContent;
        $('#chat-form').requestSubmit();
      };
    });
    log.scrollTop = log.scrollHeight;
  };
  draw();

  const form = $('#chat-form');
  form.elements.q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  $('#clear-chat').onclick = () => {
    controller?.abort();
    messages = [];
    saveChat(messages);
    draw();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const q = form.elements.q.value.trim();
    if (!q) return;
    form.elements.q.value = '';
    messages.push({ role: 'user', content: q });
    saveChat(messages);
    draw([]);
    const btn = $('#send-btn');
    btn.disabled = true;
    controller = new AbortController();
    try {
      const { job_id: jobId } = await api.post('/api/ai/chat', {
        messages: messages.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
      });
      const job = await watchJob(jobId, (j) => j.status !== 'done' && draw(j.progress), { interval: 1500, signal: controller.signal });
      if (!job) return;
      if (job.status === 'error') throw new Error(job.error);
      messages.push({ role: 'assistant', content: job.result.answer, saved: job.result.saved });
    } catch (err) {
      showError(err);
      messages.push({ role: 'assistant', content: `Sorry, that did not work: ${err.message}`, error: true });
    } finally {
      saveChat(messages);
      if ($('#chat-log')) {
        draw();
        btn.disabled = false;
        form.elements.q.focus();
      }
    }
  };
  return () => controller?.abort();
}
