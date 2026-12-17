// Who may change what. Editors can change anything. Family members can change
// themselves, people they added, and papers they uploaded.
import { db, getSetting } from '../db.js';
import { AI_ENABLED } from '../config.js';

export function canEditPerson(req, person) {
  if (req.isEditor) return true;
  if (!req.user || !person) return false;
  return person.id === req.user.person_id || (person.created_by != null && person.created_by === req.user.id);
}

export function canDeletePerson(req, person) {
  if (!person) return false;
  const owner = db.prepare('SELECT id FROM users WHERE person_id = ?').get(person.id);
  if (req.isEditor) return true;
  if (!req.user) return false;
  return person.created_by === req.user.id && person.id !== req.user.person_id && !owner;
}

export function canEditDoc(req, doc) {
  if (req.isEditor) return true;
  return !!(req.user && doc && doc.uploaded_by != null && doc.uploaded_by === req.user.id);
}

export function aiForMembers() {
  return getSetting('ai_for_members', '0') === '1';
}

// Can this person start AI work (reading papers, searching online, the family chat)?
export function canUseAI(req) {
  return AI_ENABLED && (req.isEditor || (req.isFamily && aiForMembers()));
}
