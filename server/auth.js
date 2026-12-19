import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { EDIT_PASSWORD, SITE_PASSWORD, SESSION_SECRET, IS_PROD } from './config.js';
import { db, getSetting, changeContext } from './db.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'ft_auth';
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

/*
  Who someone is, from least to most trusted:
    visitor  nobody signed in. Sees the "Family only" page, unless an editor
             turned "Family only" off in Settings (then they can look around,
             without living people's details).
    viewer   typed the SITE_PASSWORD. Can look around.
    family   typed the family code. Sees everything, changes nothing.
    member   a family account. Sees everything, can add themselves and
             relatives, upload, and edit what they added.
    editor   a family account an editor promoted, or anyone who typed the
             EDIT_PASSWORD. Can change anything.

  Anyone who came in with a code (family or editor) then picks who they are on
  the tree. That's kept in their sign in cookie, so labels read "your mother"
  and the history shows their name next to what they changed.
*/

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

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(String(password), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [kind, saltHex, hashHex] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const hash = await scrypt(String(password), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

export function editingConfigured() {
  return EDIT_PASSWORD.length > 0;
}

export function sitePasswordOn() {
  return SITE_PASSWORD.length > 0;
}

// People may type the code with spaces or capitals, so compare just letters and numbers.
const normalizeCode = (c) => String(c).toLowerCase().replace(/[^a-z0-9]/g, '');

// The family code. Editors make or type one in Settings. It lets family in to
// look around, and also works for making a family account.
export function joinCode() {
  return getSetting('join_code', '');
}

// On (the default): strangers only see the "Family only" page.
export function familyOnly() {
  return getSetting('family_only', '1') !== '0';
}

const familyCodePrint = () => fingerprint(`family:${normalizeCode(joinCode())}`);
const findPerson = db.prepare('SELECT id, first_name, last_name, nickname FROM people WHERE id = ?');

const findUser = db.prepare('SELECT * FROM users WHERE id = ?');
const touchUser = db.prepare("UPDATE users SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-1 hour'))");

// Reads the signed login cookie and sets req.user, req.role and a few shortcuts.
export function attachRole(req, _res, next) {
  let role = null;
  let user = null;
  const raw = req.signedCookies?.[COOKIE];
  if (typeof raw === 'string') {
    const parts = raw.split(':');
    if (parts[0] === 'u') {
      const row = findUser.get(Number(parts[1]));
      if (row && String(row.session_version) === parts[2]) {
        user = row;
        role = row.role === 'editor' ? 'editor' : 'member';
        touchUser.run(row.id);
      }
    } else if (parts[0] === 'editor' && editingConfigured() && parts[1] === fingerprint(EDIT_PASSWORD)) role = 'editor';
    else if (parts[0] === 'family' && joinCode() && parts[1] === familyCodePrint()) role = 'family';
    else if (parts[0] === 'viewer' && sitePasswordOn() && parts[1] === fingerprint(SITE_PASSWORD)) role = 'viewer';
    // Who someone who came in with a code said they are.
    if (!user && (role === 'editor' || role === 'family')) {
      const pid = Number(parts[2]);
      if (Number.isInteger(pid) && pid > 0 && findPerson.get(pid)) req.asPerson = pid;
    }
  }
  req.user = user;
  req.role = role;
  req.isEditor = role === 'editor';
  req.isFamily = role === 'editor' || role === 'member' || role === 'family';
  req.canChange = role === 'editor' || role === 'member';
  req.asPerson = req.asPerson || null;
  req.canView = role !== null || (!sitePasswordOn() && !familyOnly());
  next();
}

// The person someone came in as, with a code (not an account).
export function asPersonRow(req) {
  return req.asPerson ? findPerson.get(req.asPerson) : null;
}

export function requireView(req, res, next) {
  if (req.canView) return next();
  res.status(401).json({ error: 'This family site is private. Please sign in.', needLogin: true });
}

// Looking needs any family sign in. Changing things needs an editor or a
// family account (the family code is for looking only).
export function requireFamily(req, res, next) {
  const looking = req.method === 'GET' || req.method === 'HEAD';
  if (looking ? req.isFamily : req.canChange) return next();
  if (req.isFamily) {
    return res.status(403).json({ error: 'The family code lets you look at everything, but only editors can change things.' });
  }
  res.status(403).json({ error: 'Please sign in with your family account to do that.', needLogin: true });
}

export function requireEditor(req, res, next) {
  if (req.isEditor) return next();
  res.status(403).json({ error: 'Only family editors can do that.', needLogin: !req.isFamily });
}

export function requireAccount(req, res, next) {
  if (req.user) return next();
  res.status(403).json({ error: 'Please sign in with your own family account first.', needLogin: true });
}

// Very small brute force guard: 10 tries per 15 minutes per address.
const attempts = new Map();
export function tooManyAttempts(ip) {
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

const cookieOptions = () => ({ signed: true, httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: THIRTY_DAYS });

export function signInUser(res, user) {
  res.cookie(COOKIE, `u:${user.id}:${user.session_version}`, cookieOptions());
}

export function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role, person_id: u.person_id };
}

// { username, password } signs in to a family account.
// { password } alone checks the shared codes: the edit password, then the
// family code, then the site password.
export async function login(req, res) {
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Too many tries. Please wait 15 minutes and try again.' });
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (username) {
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !(await checkPassword(password, user.pass_hash))) {
      return res.status(401).json({ error: 'That name and password did not match.' });
    }
    attempts.delete(req.ip);
    signInUser(res, user);
    return res.json({ ok: true, role: user.role, user: publicUser(user) });
  }

  let role = null;
  const code = joinCode();
  const typed = password.trim();
  if (editingConfigured() && (safeEqual(password, EDIT_PASSWORD) || safeEqual(typed, EDIT_PASSWORD))) role = 'editor';
  else if (code && normalizeCode(typed) && safeEqual(normalizeCode(typed), normalizeCode(code))) role = 'family';
  else if (sitePasswordOn() && safeEqual(password, SITE_PASSWORD)) role = 'viewer';
  if (!role) {
    return res.status(401).json({ error: "That code didn't work. Check the spelling, or ask for the newest code." });
  }
  attempts.delete(req.ip);
  const print = role === 'editor' ? fingerprint(EDIT_PASSWORD) : role === 'family' ? familyCodePrint() : fingerprint(SITE_PASSWORD);
  res.cookie(COOKIE, `${role}:${print}`, cookieOptions());
  res.json({ ok: true, role });
}

// After coming in with a code: "Who are you?" Saves the person in the cookie
// (or clears it with no person_id).
export function chooseAsPerson(req, res) {
  if (req.user || !(req.role === 'editor' || req.role === 'family')) {
    return res.status(400).json({ error: 'This is only for people who came in with the family code or the editor password.' });
  }
  const pid = req.body?.person_id ? Number(req.body.person_id) : 0;
  if (pid && (!Number.isInteger(pid) || !findPerson.get(pid))) return res.status(404).json({ error: 'That person was not found.' });
  const [kind, print] = String(req.signedCookies[COOKIE]).split(':');
  res.cookie(COOKIE, `${kind}:${print}:${pid || 0}`, cookieOptions());
  res.json({ ok: true, person_id: pid || null });
}

export function cleanUsername(value) {
  const name = String(value || '').trim().toLowerCase();
  if (name.length < 3 || name.length > 60 || !/^[a-z0-9._@+-]+$/.test(name)) {
    const err = new Error('Pick a sign in name with 3 to 60 letters or numbers (no spaces). Your email works too.');
    err.status = 400;
    throw err;
  }
  return name;
}

export function checkNewPassword(password) {
  if (String(password || '').length < 6) {
    const err = new Error('Please use a password with at least 6 characters.');
    err.status = 400;
    throw err;
  }
}

// Make a family account. The code is the family join code (makes a member)
// or the edit password (makes an editor).
export async function join(req, res) {
  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ error: 'Too many tries. Please wait 15 minutes and try again.' });
  }
  const code = String(req.body?.code || '').trim();
  const familyCode = joinCode();
  let role = null;
  if (editingConfigured() && code && safeEqual(code, EDIT_PASSWORD)) role = 'editor';
  else if (familyCode && code && safeEqual(normalizeCode(code), normalizeCode(familyCode))) role = 'member';
  if (!role) {
    return res.status(401).json({
      error: familyCode ? 'That family code did not work. Ask whoever runs the site for the code.'
        : 'Joining is turned off right now. Ask whoever runs the site to turn it on in Settings.',
    });
  }
  const username = cleanUsername(req.body?.username);
  checkNewPassword(req.body?.password);
  const displayName = String(req.body?.display_name || '').trim().slice(0, 80);
  if (!displayName) return res.status(400).json({ error: 'Please tell us your name.' });
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'Someone already uses that sign in name. Try another one.' });
  }
  const passHash = await hashPassword(req.body.password);
  const info = db.prepare('INSERT INTO users (username, display_name, pass_hash, role) VALUES (?, ?, ?, ?)')
    .run(username, displayName, passHash, role);
  const user = findUser.get(Number(info.lastInsertRowid));
  // The history shows the new person as who did this.
  const change = changeContext.getStore();
  if (change) change.who = displayName || username;
  attempts.delete(req.ip);
  signInUser(res, user);
  res.status(201).json({ ok: true, role, user: publicUser(user) });
}

export function logout(_req, res) {
  res.clearCookie(COOKIE, { sameSite: 'lax', secure: IS_PROD, httpOnly: true, signed: true });
  res.json({ ok: true });
}

export { checkPassword };
