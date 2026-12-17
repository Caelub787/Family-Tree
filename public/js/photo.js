// Profile photos: pick a picture (camera, files or the archive), drag and zoom
// it inside a circle, and save a small square copy for the person's card.
import { api, uploadWithProgress } from './api.js';
import { html, $, $$, openModal, showError, toast, icon, busy, invalidatePeople } from './ui.js';

const OUT = 480;

// person: { id, display_name, photo_url }. docs: archive items to choose from.
// startUrl jumps straight to cropping that picture.
export function profilePhotoModal(person, { docs = [], startUrl = null, onSaved } = {}) {
  const images = docs.filter((d) => d.is_image && (d.view_url || d.thumb_url));
  openModal({
    title: `Photo for ${person.display_name}`,
    wide: true,
    body: html`
      <div class="pp-choose">
        <label class="btn btn-primary btn-block btn-big file-btn">${icon('camera')} Take or choose a photo
          <input type="file" accept="image/*" class="visually-hidden"></label>
        ${images.length ? html`<p class="muted small pp-or">Or use one already in the archive:</p>
          <div class="photo-choices">${images.map((d) => html`<button type="button" class="photo-choice" data-src="${d.view_url || d.thumb_url}" title="${d.title}">
            <img src="${d.thumb_url || d.view_url}" alt="${d.title}" loading="lazy"></button>`)}</div>` : ''}
        ${person.photo_url ? html`<button type="button" class="btn btn-block btn-danger-ghost" data-remove>${icon('trash')} Remove their photo</button>` : ''}
      </div>
      <div class="pp-crop" hidden>
        <p class="muted small center">Drag to move it. Pinch or use the slider to zoom.</p>
        <div class="crop-stage"><img alt="" draggable="false"><div class="crop-ring"></div></div>
        <label class="crop-zoom" aria-label="Zoom">${icon('minus')}<input type="range" min="1" max="5" step="0.01" value="1">${icon('plus')}</label>
        <label class="check keep-full" hidden><input type="checkbox" name="keep" checked><span>Also save the whole photo to the archive
          <span class="hint">So the family can see the full picture too, linked to ${person.display_name}.</span></span></label>
        <div class="form-actions">
          <button type="button" class="btn" data-back>Back</button>
          <button type="button" class="btn btn-primary" data-save>Save photo</button>
        </div>
      </div>`,
    onMount(el, close) {
      const choose = $('.pp-choose', el);
      const crop = $('.pp-crop', el);
      const stage = $('.crop-stage', el);
      const img = $('.crop-stage img', el);
      const slider = $('.crop-zoom input', el);
      const keepBox = $('.keep-full', el);
      let file = null;
      let objectUrl = null;
      // Where the picture sits: top left corner (x, y) and how much it is scaled.
      const st = { w: 0, h: 0, base: 1, zoom: 1, x: 0, y: 0, size: 0 };

      const scale = () => st.base * st.zoom;
      const clamp = () => {
        const s = scale();
        st.x = Math.min(0, Math.max(st.size - st.w * s, st.x));
        st.y = Math.min(0, Math.max(st.size - st.h * s, st.y));
      };
      const paint = () => {
        clamp();
        img.style.transform = `translate(${st.x}px, ${st.y}px) scale(${scale()})`;
        slider.value = String(st.zoom);
      };
      // Zoom while keeping the point (px, py) on the stage still.
      const zoomTo = (z, px = st.size / 2, py = st.size / 2) => {
        const before = scale();
        st.zoom = Math.min(5, Math.max(1, z));
        const after = scale();
        st.x = px - ((px - st.x) / before) * after;
        st.y = py - ((py - st.y) / before) * after;
        paint();
      };

      const showCrop = (src, fromFile) => {
        img.onload = () => {
          choose.hidden = true;
          crop.hidden = false;
          keepBox.hidden = !fromFile;
          st.size = stage.clientWidth;
          st.w = img.naturalWidth;
          st.h = img.naturalHeight;
          img.style.width = `${st.w}px`;
          img.style.height = `${st.h}px`;
          st.base = Math.max(st.size / st.w, st.size / st.h);
          st.zoom = 1;
          st.x = (st.size - st.w * st.base) / 2;
          st.y = (st.size - st.h * st.base) / 2;
          paint();
        };
        img.onerror = () => showError(new Error('That picture could not be opened. Try a JPG or PNG.'));
        img.src = src;
      };

      $('input[type=file]', el).onchange = (e) => {
        const f = e.target.files[0];
        // Clear the box so picking the same picture again still works.
        e.target.value = '';
        if (!f) return;
        file = f;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = URL.createObjectURL(f);
        showCrop(objectUrl, true);
      };
      $$('[data-src]', el).forEach((b) => {
        b.onclick = () => {
          file = null;
          showCrop(b.dataset.src, false);
        };
      });
      $('[data-back]', el).onclick = () => {
        crop.hidden = true;
        choose.hidden = false;
      };
      slider.oninput = () => zoomTo(Number(slider.value));

      // Dragging with a finger or mouse, and pinching with two fingers.
      const pointers = new Map();
      let pinch = null;
      const local = (e) => {
        const r = stage.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };
      stage.addEventListener('pointerdown', (e) => {
        stage.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, local(e));
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: st.zoom };
        }
      });
      stage.addEventListener('pointermove', (e) => {
        if (!pointers.has(e.pointerId)) return;
        const prev = pointers.get(e.pointerId);
        const now = local(e);
        pointers.set(e.pointerId, now);
        if (pointers.size === 1) {
          st.x += now.x - prev.x;
          st.y += now.y - prev.y;
          paint();
        } else if (pointers.size === 2 && pinch) {
          const [a, b] = [...pointers.values()];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          zoomTo(pinch.zoom * (dist / pinch.dist), (a.x + b.x) / 2, (a.y + b.y) / 2);
        }
      });
      const lift = (e) => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinch = null;
      };
      stage.addEventListener('pointerup', lift);
      stage.addEventListener('pointercancel', lift);
      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        const p = local(e);
        zoomTo(st.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), p.x, p.y);
      }, { passive: false });

      $('[data-save]', el).onclick = async (e) => {
        const btn = e.currentTarget;
        const s = scale();
        const canvas = document.createElement('canvas');
        canvas.width = OUT;
        canvas.height = OUT;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, -st.x / s, -st.y / s, st.size / s, st.size / s, 0, 0, OUT, OUT);
        busy(btn, true, 'Saving...');
        try {
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
          const fd = new FormData();
          fd.append('photo', blob, 'photo.jpg');
          await uploadWithProgress(`/api/people/${person.id}/photo`, fd, () => {});
          if (file && $('input[name=keep]', el).checked) {
            const full = new FormData();
            full.append('files', file, file.name);
            full.append('people', String(person.id));
            full.append('doc_type', 'photo');
            await uploadWithProgress('/api/documents', full, () => {}).catch(() => {});
          }
          invalidatePeople();
          close();
          toast('Photo saved.', 'success');
          onSaved?.();
        } catch (err) {
          showError(err);
          busy(btn, false);
        }
      };

      const remove = $('[data-remove]', el);
      if (remove) {
        remove.onclick = async () => {
          try {
            await api.del(`/api/people/${person.id}/photo`);
            invalidatePeople();
            close();
            toast('Photo removed.', 'success');
            onSaved?.();
          } catch (err) {
            showError(err);
          }
        };
      }
      if (startUrl) showCrop(startUrl, false);
    },
  });
}

// "Use as their photo" from a paper or photo: pick who, then crop.
export function useAsPhotoModal(doc, people, { onSaved } = {}) {
  if (people.length === 1) {
    profilePhotoModal({ id: people[0].id, display_name: people[0].name, photo_url: null }, { startUrl: doc.view_url || doc.thumb_url, onSaved });
    return;
  }
  openModal({
    title: 'Use this photo for...',
    body: html`<p class="muted">You can crop it to just their face next.</p>
      <div class="sheet-actions">${people.map((p) => html`<button class="sheet-action" data-person="${p.id}"><span class="ico">${icon('user')}</span><strong>${p.name}</strong></button>`)}</div>`,
    onMount(el, close) {
      $$('[data-person]', el).forEach((b) => {
        b.onclick = () => {
          const p = people.find((x) => x.id === Number(b.dataset.person));
          close();
          profilePhotoModal({ id: p.id, display_name: p.name, photo_url: null }, { startUrl: doc.view_url || doc.thumb_url, onSaved });
        };
      });
    },
  });
}

