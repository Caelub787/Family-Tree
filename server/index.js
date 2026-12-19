import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import multer from 'multer';
import { PORT, ROOT_DIR, SESSION_SECRET, IS_PROD, EDIT_PASSWORD, AI_ENABLED, DATA_DIR } from './config.js';
import { getSetting, DEFAULT_TITLE } from './db.js';
import { attachRole, login, logout, join, chooseAsPerson } from './auth.js';
import accountRoutes from './routes/account.js';
import peopleRoutes from './routes/people.js';
import documentRoutes, { filesRouter } from './routes/documents.js';
import aiRoutes from './routes/ai.js';
import adminRoutes from './routes/admin.js';
import placeRoutes from './routes/places.js';
import importRoutes from './routes/imports.js';
import historyRoutes from './routes/history.js';
import { historyMiddleware, emptyOldTrash } from './services/history.js';
import { warmUp as warmUpPlaces } from './services/places.js';
import { fillMemoryGaps } from './services/memory.js';
import { sendIndex, sendServiceWorker } from './shell.js';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/healthz', (_req, res) => res.send('ok'));

// Squeeze text files (scripts, styles, data) before sending them. It makes the
// first visit on a phone several times faster. Live updates are left alone,
// since squeezing would hold their messages back.
app.use(compression({
  filter: (req, res) => !req.path.startsWith('/api/live') && compression.filter(req, res),
}));

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser(SESSION_SECRET));
app.use(attachRole);

// Answers depend on who is signed in (labels like "your mother", private details),
// so a shared phone or tablet must never reuse one person's answers for the next.
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Only accept changes sent by our own pages (JSON or uploads), never plain cross site forms.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Blocked a request from another website.' });
    } catch {
      return res.status(403).json({ error: 'Blocked a request from another website.' });
    }
  }
  next();
});

// Every save is kept in the history, and every open page hears about it.
app.use('/api', historyMiddleware);

app.post('/api/login', login);
app.post('/api/logout', logout);
app.post('/api/join', join);
app.post('/api/me/as', chooseAsPerson);
app.use('/api', accountRoutes);
app.use('/api', adminRoutes);
app.use('/api', peopleRoutes);
app.use('/api', documentRoutes);
app.use('/api', aiRoutes);
app.use('/api', placeRoutes);
app.use('/api', importRoutes);
app.use('/api', historyRoutes);
app.use(filesRouter);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// What phones and computers need to install the site as an app.
// The app's name follows the site title set in Settings.
const appShortName = (title) => (title.length <= 14 ? title : 'Family Tree');
app.get('/manifest.webmanifest', (_req, res) => {
  const title = getSetting('site_title', DEFAULT_TITLE);
  res.type('application/manifest+json');
  res.set('Cache-Control', 'no-cache');
  res.send(JSON.stringify({
    id: '/',
    name: title,
    short_name: appShortName(title),
    description: 'Our family tree, with the photos, letters and papers that go with it.',
    start_url: '/#/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f6f1ea',
    theme_color: '#fffcf7',
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/img/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/img/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    shortcuts: [
      { name: 'Family tree', url: '/#/', icons: [{ src: '/img/icon-192.png', sizes: '192x192' }] },
      { name: 'People', url: '/#/people', icons: [{ src: '/img/icon-192.png', sizes: '192x192' }] },
      { name: 'Archive', url: '/#/documents', icons: [{ src: '/img/icon-192.png', sizes: '192x192' }] },
    ],
  }));
});

// Libraries used by the tree page, served from our own server.
const nm = path.join(ROOT_DIR, 'node_modules');
app.use('/vendor/d3', express.static(path.join(nm, 'd3', 'dist'), { maxAge: '7d' }));
app.use('/vendor/family-chart', express.static(path.join(nm, 'family-chart', 'dist'), { maxAge: '7d' }));
app.use('/vendor/fonts', express.static(path.join(nm, '@fontsource-variable', 'fraunces', 'files'), { maxAge: '30d' }));

// The page itself and the service worker are filled in by shell.js.
// Invite links look like /join/maple-river-42 (no # or ?, which some texting
// apps cut off). The page reads the code from the address.
app.get(['/', '/index.html'], (req, res) => sendIndex(req, res));
app.get('/sw.js', sendServiceWorker);
app.get('/join/:code', (req, res) => sendIndex(req, res, { invite: true }));

// No long caching for our own files, so phones always get the newest version
// right after a deploy. (The installed app keeps its own copy; see sw.js.)
app.use(express.static(path.join(ROOT_DIR, 'public'), { maxAge: 0, index: false }));
app.get('/{*splat}', (req, res) => sendIndex(req, res));

// Friendly error messages for the web page.
app.use((err, req, res, _next) => {
  let status = err.status || err.statusCode || 500;
  let message = err.expose || status < 500 ? err.message : 'Something went wrong on the server.';
  if (err instanceof multer.MulterError) {
    status = 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? 'One of the files is too big.' : `Upload problem: ${err.message}`;
  }
  if (status >= 500) console.error(err);
  if (req.path.startsWith('/api') || req.path.startsWith('/files')) return res.status(status).json({ error: message });
  res.status(status).send(message);
});

app.listen(PORT, () => {
  console.log(`Family archive running on port ${PORT}`);
  console.log(`Data folder: ${DATA_DIR}`);
  if (!EDIT_PASSWORD) console.warn('EDIT_PASSWORD is not set, so nobody can sign in to make changes yet.');
  if (!AI_ENABLED) console.warn('ANTHROPIC_API_KEY is not set, so the AI features are turned off.');
  warmUpPlaces();
});

// A background task that trips up is written to the log. It shouldn't take the
// whole site down (everyone would see Render's "Bad Gateway" page while it restarts).
process.on('unhandledRejection', (err) => console.error('A background task failed:', err));

// Fingerprint older files and save earlier readings into the AI's memory, in the background.
setTimeout(() => fillMemoryGaps().catch((err) => console.error('Reading memory check failed:', err)), 2000);
// Files removed more than 90 days ago (and not brought back by an undo) are cleared out now and then.
const clearTrash = () => {
  try {
    emptyOldTrash();
  } catch (err) {
    console.error('Could not clear old files:', err);
  }
};
setTimeout(clearTrash, 10000);
setInterval(clearTrash, 24 * 60 * 60 * 1000).unref();
