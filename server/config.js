import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '..');

// Where the database and uploaded files live. On Render this points at the
// persistent disk (see render.yaml). Locally it defaults to ./data
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
export const AVATAR_DIR = path.join(UPLOAD_DIR, 'avatars');
export const DB_PATH = path.join(DATA_DIR, 'family.db');

export const PORT = Number(process.env.PORT || 3000);
export const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;

// Password that lets family members add and change things.
export const EDIT_PASSWORD = process.env.EDIT_PASSWORD || '';
// Optional password that visitors need just to look at the site.
export const SITE_PASSWORD = process.env.SITE_PASSWORD || '';

let secret = process.env.SESSION_SECRET;
if (!secret) {
  if (IS_PROD) console.warn('SESSION_SECRET is not set. Logins will reset whenever the server restarts.');
  secret = crypto.randomBytes(32).toString('hex');
}
export const SESSION_SECRET = secret;

export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 100);

export const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
export const AI_ENABLED = !!(ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
