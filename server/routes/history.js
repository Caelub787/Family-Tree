// The change history (editors), undo, live updates, and who edited what.
import { Router } from 'express';
import { requireView, requireEditor, requireFamily } from '../auth.js';
import { httpError } from '../services/people.js';
import {
  listHistory, changeDetail, undoChange, restoreBefore, documentAuthors, personAuthors,
} from '../services/history.js';
import { openLiveStream } from '../services/live.js';
import { db } from '../db.js';

const router = Router();

const idParam = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'Bad id.');
  return n;
};
const optId = (v) => (v === undefined || v === '' ? null : idParam(v));

// One connection per open page; changes are pushed down it as they happen.
router.get('/live', requireView, (req, res) => openLiveStream(req, res));

router.get('/history', requireEditor, (req, res) => {
  const out = listHistory({
    person: optId(req.query.person),
    doc: optId(req.query.doc),
    userId: optId(req.query.user),
    before: optId(req.query.before),
    limit: Math.min(100, Number(req.query.limit) || 30),
  });
  // Who has made changes, for the filter.
  out.people_who_edited = db.prepare(`SELECT u.id, u.display_name, u.username FROM users u
    WHERE EXISTS (SELECT 1 FROM changesets c WHERE c.user_id = u.id) ORDER BY u.display_name`).all()
    .map((u) => ({ id: u.id, name: u.display_name || u.username }));
  res.json(out);
});

router.get('/history/:id', requireEditor, (req, res) => {
  res.json(changeDetail(idParam(req.params.id)));
});

router.post('/history/:id/undo', requireEditor, (req, res) => {
  res.json({ ok: true, ...undoChange(idParam(req.params.id)) });
});

router.post('/history/entries/:id/restore', requireEditor, (req, res) => {
  res.json({ ok: true, ...restoreBefore(idParam(req.params.id)) });
});

// Who changed each part of a paper or a person's page. Signed in family only.
router.get('/documents/:id/authors', requireFamily, (req, res) => {
  const d = db.prepare('SELECT is_private FROM documents WHERE id = ?').get(idParam(req.params.id));
  if (!d) throw httpError(404, 'That paper is not in the archive any more.');
  res.json(documentAuthors(idParam(req.params.id)));
});

router.get('/people/:id/authors', requireFamily, (req, res) => {
  res.json(personAuthors(idParam(req.params.id)));
});

export default router;
