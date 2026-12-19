// Small helpers for talking to the server.

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// One id per open tab. The server sends it back with live updates, so a tab
// knows which changes it made itself and doesn't reload for them.
function makeClientId() {
  let id = sessionStorage.getItem('client-id');
  if (!id) {
    id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^\w-]/g, '').slice(0, 40);
    sessionStorage.setItem('client-id', id);
  }
  return id;
}
export const clientId = makeClientId();

// The page starts asking for the first bits of family data before the app's
// scripts have even arrived (see server/shell.js). Use those answers once, if
// they're fresh.
function earlyAnswer(method, url) {
  const early = window.__early;
  if (method !== 'GET' || !early?.[url] || Date.now() - early.at > 15000) return null;
  const answer = early[url];
  delete early[url];
  return answer.catch(() => null);
}

// While the site restarts (Render does this for a minute or two after each
// update) Render answers with its own "Bad Gateway" web page. Nobody should
// ever see that page's code: they get a plain message, and pages wait for the
// site to come back (see app.js).
const RESTARTING = new Set([502, 503, 504]);
export const RESTARTING_MESSAGE = 'The archive is restarting, which takes a minute or two after an update. Try again in a moment.';

// Our server always answers in JSON. Anything else (undefined here) came from
// somewhere in between, like Render's error page.
function readBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function failure(status, data) {
  if (RESTARTING.has(status) || (status >= 500 && data === undefined)) {
    const err = new ApiError(RESTARTING_MESSAGE, status, null);
    err.restarting = true;
    return err;
  }
  if (typeof data?.error === 'string' && data.error) return new ApiError(data.error, status, data);
  if (status === 413) return new ApiError('That is too big to send in one go.', status, null);
  return new ApiError(`Something went wrong (${status}).`, status, data ?? null);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(method, url, body) {
  // Signing in or changing anything means those early answers may be out of date.
  if (method !== 'GET') window.__early = null;
  // Looking things up waits out a quick restart before giving up. Saves are
  // never sent twice by themselves, so nothing can be saved twice.
  for (const wait of [1500, 3000, 5000, null]) {
    try {
      return await requestOnce(method, url, body);
    } catch (err) {
      if (method !== 'GET' || !err.restarting || wait === null) throw err;
      await sleep(wait);
    }
  }
  return null;
}

async function requestOnce(method, url, body) {
  const early = await earlyAnswer(method, url);
  if (early) {
    const data = readBody(early.text);
    if (early.ok && data !== undefined) return data;
    if (!early.ok && data !== undefined && !RESTARTING.has(early.status)) throw failure(early.status, data);
    // Caught the site mid restart: ask again below.
  }
  const opts = { method, headers: { 'X-Client': clientId }, credentials: 'same-origin' };
  // Who a visitor said they are ("Who are you?"), so labels read "your mother".
  // The server ignores it for family accounts.
  const viewer = localStorage.getItem('viewer-person');
  if (viewer) opts.headers['X-Viewer'] = viewer;
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch {
    throw new ApiError('Could not reach the website. Check your internet connection.', 0);
  }
  const data = readBody(await res.text());
  if (!res.ok) throw failure(res.status, data);
  if (data === undefined) throw new ApiError('The website sent back something unexpected. Try again in a moment.', res.status);
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  del: (url, body) => request('DELETE', url, body),
};

// Upload with a progress callback (fetch cannot report upload progress).
export function uploadWithProgress(url, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('X-Client', clientId);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      const data = readBody(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data ?? null);
      else reject(failure(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError('The upload was interrupted. Check your connection and try again.', 0));
    xhr.send(formData);
  });
}

// Wait for a background AI job, calling onUpdate with each new state.
export async function watchJob(jobId, onUpdate, { interval = 1500, signal } = {}) {
  for (;;) {
    if (signal?.aborted) return null;
    const { job } = await api.get(`/api/jobs/${jobId}`);
    onUpdate?.(job);
    if (job.status === 'done' || job.status === 'error') return job;
    await new Promise((r) => setTimeout(r, interval));
  }
}
