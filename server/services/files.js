import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { UPLOAD_DIR, THUMB_DIR } from '../config.js';

sharp.cache(false);

// Image types the browser can show directly.
const WEB_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);
// Image types we can read but browsers cannot show, so we make a JPEG copy for viewing.
const CONVERT_IMAGES = new Set(['image/tiff', 'image/bmp', 'image/heic', 'image/heif']);

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.bmp': 'image/bmp', '.heic': 'image/heic',
  '.heif': 'image/heif', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/plain',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function guessMime(originalName, reported) {
  const ext = path.extname(originalName || '').toLowerCase();
  if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  return reported || 'application/octet-stream';
}

export function newStoredName(originalName) {
  let ext = path.extname(originalName || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (ext.length > 8) ext = '';
  return crypto.randomBytes(12).toString('hex') + ext;
}

export function uploadPath(fileName) {
  return path.join(UPLOAD_DIR, path.basename(fileName));
}

export function thumbPath(fileName) {
  return path.join(THUMB_DIR, path.parse(path.basename(fileName)).name + '.thumb.webp');
}

export function viewPath(fileName) {
  return path.join(THUMB_DIR, path.parse(path.basename(fileName)).name + '.view.jpg');
}

export function isImage(mime) {
  return WEB_IMAGES.has(mime) || CONVERT_IMAGES.has(mime);
}

// Photos, scans, PDFs and plain text. Audio, video and Word files are kept
// in the archive but the AI cannot read them, so they are never queued.
const AI_TYPES = [...WEB_IMAGES, ...CONVERT_IMAGES, 'application/pdf', 'text/plain'];
export function aiCanRead(mime) {
  return AI_TYPES.includes(mime);
}
// The same test for SQL, on a documents table called d.
export const AI_READABLE_SQL = `d.mime_type IN (${AI_TYPES.map((t) => `'${t}'`).join(', ')})`;

export function needsViewCopy(mime) {
  return CONVERT_IMAGES.has(mime);
}

// Makes a small preview, and a browser friendly copy for TIFF and similar.
// Returns { width, height, hasThumb }.
export async function processUpload(fileName, mime) {
  const result = { width: null, height: null, hasThumb: false };
  if (!isImage(mime)) return result;
  const src = uploadPath(fileName);
  try {
    const meta = await sharp(src, { failOn: 'none', limitInputPixels: false }).metadata();
    const rotated = (meta.orientation || 1) >= 5;
    result.width = rotated ? meta.height : meta.width;
    result.height = rotated ? meta.width : meta.height;
    await sharp(src, { failOn: 'none', limitInputPixels: false })
      .rotate()
      .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(thumbPath(fileName));
    result.hasThumb = true;
    if (needsViewCopy(mime)) {
      await sharp(src, { failOn: 'none', limitInputPixels: false })
        .rotate()
        .resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 88 })
        .toFile(viewPath(fileName));
    }
  } catch (err) {
    console.warn(`Could not make a preview for ${fileName}: ${err.message}`);
  }
  return result;
}

export function removeStoredFiles(fileName) {
  for (const p of [uploadPath(fileName), thumbPath(fileName), viewPath(fileName)]) {
    fs.rm(p, { force: true }, () => {});
  }
}

// Claude reads images best up to about 3.75 million pixels (4784 image tokens)
// and 2576 pixels on the long side, and each image must be under 5 MB.
export async function imageForAI(fileName) {
  const src = uploadPath(fileName);
  const meta = await sharp(src, { failOn: 'none', limitInputPixels: false }).metadata();
  const turned = (meta.orientation || 1) >= 5;
  const w = (turned ? meta.height : meta.width) || 1;
  const h = (turned ? meta.width : meta.height) || 1;
  const maxArea = 4784 * 28 * 28;
  const scale = Math.min(1, 2576 / Math.max(w, h), Math.sqrt(maxArea / (w * h)));
  const width = Math.max(1, Math.floor(w * scale));
  const height = Math.max(1, Math.floor(h * scale));
  for (const quality of [88, 80, 70, 60]) {
    const buf = await sharp(src, { failOn: 'none', limitInputPixels: false })
      .rotate()
      .resize({ width, height, fit: 'inside' })
      .jpeg({ quality })
      .toBuffer();
    if (buf.length * 4 / 3 < 4.8 * 1024 * 1024) return { data: buf.toString('base64'), mediaType: 'image/jpeg' };
  }
  throw new Error('This image is too large for the AI to read, even after shrinking it.');
}
