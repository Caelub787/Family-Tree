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

async function request(method, url, body) {
  // Signing in or changing anything means those early answers may be out of date.
  if (method !== 'GET') window.__early = null;
  const early = await earlyAnswer(method, url);
  if (early) {
    let data = null;
    try {
      data = early.text ? JSON.parse(early.text) : null;
    } catch {
      data = { error: early.text };
    }
    if (!early.ok) throw new ApiError(data?.error || `Something went wrong (${early.status}).`, early.status, data);
    return data;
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
  let data = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new ApiError(data?.error || `Something went wrong (${res.status}).`, res.status, data);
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
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(data?.error || `Upload failed (${xhr.status}).`, xhr.status, data));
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
