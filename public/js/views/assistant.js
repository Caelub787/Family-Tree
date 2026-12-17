import { api, watchJob } from '../api.js';
import { canUseAI, canChat, aiReady, isFamily } from '../app.js';
import { html, setHTML, $, $$, renderRichText, showError, plural, icon } from '../ui.js';

const KEY = 'assistant-chat';
// The job id of a question still being answered, so leaving the page and
// coming back picks the answer up instead of losing it.
const PENDING = 'assistant-pending';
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
      <div class="notice">${!aiReady()
        ? 'The AI helper is not set up on this site yet. Whoever runs the site can add an ANTHROPIC_API_KEY in the Render settings to turn it on.'
        : isFamily() ? 'An editor has not turned the AI on for family accounts yet. They can do that in Settings.'
          : html`Please <a href="#/login">sign in</a> to use the AI helper.`}</div></div>`);
    return;
  }
  let messages = loadChat();
  setHTML(app, html`
    <div class="chat-page">
      <div class="chat-head">
        <div>
          <h1>Ask about the family</h1>
          <p class="muted small">It can read every paper in the archive, look things up in the tree, and search the web for records we do not have yet.
            ${canUseAI() ? 'Records it finds online get saved on that person\'s page.' : ''} It can make mistakes, so check anything important.</p>
        </div>
        <button class="icon-btn" id="clear-chat" aria-label="Start over" title="Start over">${icon('refresh')}</button>
      </div>
      <div class="chat-log" id="chat-log"></div>
      <form class="chat-input" id="chat-form">
        <textarea name="q" rows="1" placeholder="Ask anything..." enterkeyhint="send" required></textarea>
        <button class="btn btn-primary" id="send-btn" aria-label="Send">${icon('send')}</button>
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
  const box = form.elements.q;
  box.addEventListener('input', () => {
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + 2, 160)}px`;
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(hover: hover)').matches) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  $('#clear-chat').onclick = () => {
    controller?.abort();
    sessionStorage.removeItem(PENDING);
    messages = [];
    saveChat(messages);
    draw();
    $('#send-btn').disabled = false;
  };

  // Waits for the answer to a question and adds it to the chat.
  const waitFor = async (jobId) => {
    const btn = $('#send-btn');
    btn.disabled = true;
    controller = new AbortController();
    const mine = controller;
    let finished = true;
    try {
      const job = await watchJob(jobId, (j) => j.status !== 'done' && $('#chat-log') && draw(j.progress), { interval: 1500, signal: mine.signal });
      if (!job) {
        // Left the page or started over. The answer is picked up next time.
        finished = false;
        return;
      }
      if (job.status === 'error') throw new Error(job.error);
      messages.push({ role: 'assistant', content: job.result.answer, saved: job.result.saved });
    } catch (err) {
      if (err.status === 404) {
        messages.push({ role: 'assistant', content: 'Sorry, that answer was lost. Please ask again.', error: true });
      } else {
        showError(err);
        messages.push({ role: 'assistant', content: `Sorry, that did not work: ${err.message}`, error: true });
      }
    } finally {
      if (finished && sessionStorage.getItem(PENDING) === String(jobId)) {
        sessionStorage.removeItem(PENDING);
        saveChat(messages);
      }
      if ($('#chat-log') && !mine.signal.aborted) {
        draw();
        btn.disabled = false;
      }
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const q = form.elements.q.value.trim();
    if (!q) return;
    form.elements.q.value = '';
    form.elements.q.style.height = '';
    messages.push({ role: 'user', content: q });
    saveChat(messages);
    draw([]);
    const btn = $('#send-btn');
    btn.disabled = true;
    let jobId;
    try {
      ({ job_id: jobId } = await api.post('/api/ai/chat', {
        messages: messages.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
      }));
    } catch (err) {
      showError(err);
      messages.push({ role: 'assistant', content: `Sorry, that did not work: ${err.message}`, error: true });
      saveChat(messages);
      if ($('#chat-log')) {
        draw();
        btn.disabled = false;
      }
      return;
    }
    sessionStorage.setItem(PENDING, String(jobId));
    await waitFor(jobId);
  };

  const pending = sessionStorage.getItem(PENDING);
  if (pending) {
    draw([]);
    waitFor(pending);
  }
  return () => controller?.abort();
}
