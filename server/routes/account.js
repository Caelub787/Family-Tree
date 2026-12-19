import crypto from 'node:crypto';
import { Router } from 'express';
import { db, setSetting, parseJSON } from '../db.js';
import {
  requireAccount, requireEditor, publicUser, signInUser, hashPassword, checkPassword, checkNewPassword, joinCode,
} from '../auth.js';
import { EDIT_PASSWORD } from '../config.js';
import { getPerson, shapePerson, httpError, displayName, couldBeLiving } from '../services/people.js';
import { placeUser, claimPerson, markLiving } from '../services/placement.js';

const router = Router();

function idParam(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Bad id.');
  return id;
}

const WORDS = ['oak', 'maple', 'river', 'harbor', 'meadow', 'willow', 'cedar', 'prairie', 'orchard', 'lantern', 'garden',
  'robin', 'sparrow', 'cabin', 'creek', 'valley', 'birch', 'clover', 'hollow', 'canyon', 'pebble', 'thistle', 'quilt',
  'kettle', 'porch', 'hearth', 'acorn', 'aspen', 'basket', 'bramble', 'button', 'candle', 'cottage', 'harvest', 'juniper'];

function friendlyCode() {
  const pick = () => WORDS[crypto.randomInt(WORDS.length)];
  return `${pick()}-${pick()}-${crypto.randomInt(10, 100)}`;
}

// Living people with no account yet whose name looks like the new member's.
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function claimSuggestions(user) {
  const words = fold(user.display_name).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  // Anyone who could still be living, even if marked as passed away by mistake.
  const rows = db.prepare(`SELECT p.* FROM people p
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.person_id = p.id)`).all().filter(couldBeLiving);
  return rows
    .map((p) => {
      const first = fold(p.first_name);
      const nick = fold(p.nickname);
      // Any last name they've had: married, maiden or another name.
      const lasts = new Set([p.last_name, p.maiden_name, ...parseJSON(p.other_names, []).map((n) => n?.name)]
        .flatMap((n) => fold(n).split(/\s+/)).filter(Boolean));
      let score = 0;
      if (first && first === words[0]) score += 2;
      if (nick && nick === words[0]) score += 2;
      if (words.slice(1).some((w) => lasts.has(w))) score += 1;
      return { p, score };
    })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ p }) => {
      const s = shapePerson(p, true);
      return { id: s.id, display_name: s.display_name, full_name: s.full_name, life_span: s.life_span, photo_url: s.photo_url, sex: s.sex };
    });
}

router.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null, role: req.role });
  const person = req.user.person_id ? getPerson(req.user.person_id) : null;
  res.json({
    user: publicUser(req.user),
    role: req.role,
    person: person ? shapePerson(person, true) : null,
    suggestions: person ? [] : claimSuggestions(req.user),
  });
});

router.put('/me', requireAccount, (req, res) => {
  const name = String(req.body?.display_name || '').trim().slice(0, 80);
  if (!name) throw httpError(400, 'Please enter your name.');
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, req.user.id);
  res.json({ ok: true });
});

router.post('/me/password', requireAccount, async (req, res) => {
  if (!(await checkPassword(String(req.body?.current || ''), req.user.pass_hash))) {
    throw httpError(400, 'Your current password was not right.');
  }
  checkNewPassword(req.body?.next);
  const hash = await hashPassword(req.body.next);
  db.prepare('UPDATE users SET pass_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hash, req.user.id);
  // Signs out every other device, but keeps this one signed in.
  signInUser(res, db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id));
  res.json({ ok: true });
});

// "That's me": link my account to someone already on the tree.
router.post('/me/claim', requireAccount, (req, res) => {
  claimPerson(req.user, idParam(req.body?.person_id));
  res.json({ ok: true });
});

router.delete('/me/claim', requireAccount, (req, res) => {
  db.prepare('UPDATE users SET person_id = NULL WHERE id = ?').run(req.user.id);
  res.json({ ok: true });
});

// Put me on the tree, adding anyone in between.
router.post('/me/place', requireAccount, (req, res) => {
  res.status(201).json(placeUser(req.user, req.body));
});

/* ---------- Family accounts, for editors ---------- */

router.get('/users', requireEditor, (_req, res) => {
  const rows = db.prepare(`SELECT u.*, p.first_name, p.last_name, p.nickname FROM users u
    LEFT JOIN people p ON p.id = u.person_id ORDER BY u.created_at DESC`).all();
  res.json({
    join_code: joinCode(),
    users: rows.map((u) => ({
      ...publicUser(u),
      person_name: u.person_id ? displayName(u) : null,
      created_at: u.created_at,
      last_seen_at: u.last_seen_at,
    })),
  });
});

// The family code: a new made up one, one the editor typed, or off.
// Changing it means everyone who came in with the old code types the new one.
router.post('/users/join-code', requireEditor, (req, res) => {
  let code = '';
  if (req.body?.action === 'set') {
    code = String(req.body?.code || '').trim().replace(/\s+/g, ' ');
    const letters = code.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (letters.length < 6 || code.length > 60) throw httpError(400, 'Please use a family code with at least 6 letters or numbers.');
    if (EDIT_PASSWORD && letters === EDIT_PASSWORD.toLowerCase().replace(/[^a-z0-9]/g, '')) {
      throw httpError(400, 'That is the editor password. Pick a different code for the family.');
    }
  } else if (req.body?.action !== 'off') code = friendlyCode();
  setSetting('join_code', code);
  res.json({ join_code: code });
});

router.put('/users/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw httpError(404, 'That account was not found.');
  if ('role' in req.body) {
    const role = req.body.role === 'editor' ? 'editor' : 'member';
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  }
  if ('person_id' in req.body) {
    if (req.body.person_id) {
      const pid = idParam(req.body.person_id);
      if (!getPerson(pid)) throw httpError(404, 'That person was not found.');
      const owner = db.prepare('SELECT id FROM users WHERE person_id = ?').get(pid);
      if (owner && owner.id !== id) throw httpError(409, 'Another account is already linked to that person.');
      db.prepare('UPDATE users SET person_id = ? WHERE id = ?').run(pid, id);
      if (couldBeLiving(getPerson(pid))) markLiving(pid);
    } else {
      db.prepare('UPDATE users SET person_id = NULL WHERE id = ?').run(id);
    }
  }
  res.json({ ok: true });
});

// Makes a new password for someone who forgot theirs. The editor passes it on.
router.post('/users/:id/reset-password', requireEditor, async (req, res) => {
  const id = idParam(req.params.id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw httpError(404, 'That account was not found.');
  const password = friendlyCode().replace(/-/g, '');
  db.prepare('UPDATE users SET pass_hash = ?, session_version = session_version + 1 WHERE id = ?')
    .run(await hashPassword(password), id);
  res.json({ password });
});

router.delete('/users/:id', requireEditor, (req, res) => {
  const id = idParam(req.params.id);
  if (req.user?.id === id) throw httpError(400, 'You cannot remove your own account while signed in to it.');
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

export default router;
