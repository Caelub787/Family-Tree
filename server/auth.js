import crypto from 'node:crypto';
import { EDIT_PASSWORD, SITE_PASSWORD, SESSION_SECRET, IS_PROD } from './config.js';

const COOKIE = 'ft_auth';
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

// A short fingerprint of a password, so changing the password on Render
// signs everyone out automatically.
function fingerprint(password) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(password).digest('hex').slice(0, 16);
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function editingConfigured() {
  return EDIT_PASSWORD.length > 0;
}

export function sitePasswordOn() {
  return SITE_PASSWORD.length > 0;
}

// Reads the signed login cookie and sets req.role, req.isEditor and req.canView.
export function attachRole(req, _res, next) {
  let role = null;
  const raw = req.signedCookies?.[COOKIE];
  if (typeof raw === 'string') {
    const [r, fp] = raw.split(':');
    if (r === 'editor' && editingConfigured() && fp === fingerprint(EDIT_PASSWORD)) role = 'editor';
    else if (r === 'viewer' && sitePasswordOn() && fp === fingerprint(SITE_PASSWORD)) role = 'viewer';
  }
  req.role = role;
  req.isEditor = role === 'editor';
  req.canView = !sitePasswordOn() || role === 'editor' || role === 'viewer';
  next();
}

export function requireView(req, res, next) {
  if (req.canView) return next();
  res.status(401).json({ error: 'This family site is private. Please enter the family password.', needLogin: true });
}

export function requireEditor(req, res, next) {
  if (req.isEditor) return next();
  res.status(403).json({ error: 'Please sign in as a family editor to make changes.', needLogin: true });
}

// Very small brute force guard: 10 tries per 15 minutes per address.
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const entry = attempts.get(ip) || { count: 0, since: now };
  if (now - entry.since > 15 * 60 * 1000) {
    entry.count = 0;
    entry.since = now;
  }
  entry.count += 1;
  attempts.set(ip, entry);
  return entry.count > 10;
}

export function login(req, res) {
  const password = String(req.body?.password || '');
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Too many tries. Please wait 15 minutes and try again.' });
  }
  let role = null;
  if (editingConfigured() && safeEqual(password, EDIT_PASSWORD)) role = 'editor';
  else if (sitePasswordOn() && safeEqual(password, SITE_PASSWORD)) role = 'viewer';
  if (!role) return res.status(401).json({ error: 'That password did not work.' });

  attempts.delete(req.ip);
  const pw = role === 'editor' ? EDIT_PASSWORD : SITE_PASSWORD;
  res.cookie(COOKIE, `${role}:${fingerprint(pw)}`, {
    signed: true,
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PROD,
    maxAge: THIRTY_DAYS,
  });
  res.json({ ok: true, role });
}

export function logout(_req, res) {
  res.clearCookie(COOKIE, { sameSite: 'lax', secure: IS_PROD, httpOnly: true });
  res.json({ ok: true });
}
