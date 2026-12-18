// Small bits of movement that make the site feel alive: pages easing in,
// photos fading in as they load, and a thin bar at the top while a page loads.
// Everything here is skipped for people who turned on "reduce motion".

const quiet = window.matchMedia('(prefers-reduced-motion: reduce)');

export const reduceMotion = () => quiet.matches;

// Runs fn after the element's leaving animation, or right away when there is none.
export function afterLeaving(el, cls, ms, fn) {
  if (reduceMotion() || !el) {
    fn();
    return;
  }
  el.classList.add(cls);
  setTimeout(() => {
    el.classList.remove(cls);
    fn();
  }, ms);
}

// The page you just moved to eases in. Only on a real move, not when a live
// update redraws the page you are already on.
let enterTimer = 0;
export function pageEntering(app, on = true) {
  clearTimeout(enterTimer);
  app.classList.toggle('entering', on && !reduceMotion());
  if (on) enterTimer = setTimeout(() => app.classList.remove('entering'), 1600);
}

// A thin bar across the top when a page takes a moment to load.
let barTimer = 0;
export function loadingBar(on) {
  clearTimeout(barTimer);
  if (on) barTimer = setTimeout(() => document.body.classList.add('route-loading'), 160);
  else document.body.classList.remove('route-loading');
}

// Photos fade in once they have loaded, instead of popping in a piece at a time.
// Only pictures that are still loading when they show up get this, so nothing
// already on screen ever blinks.
function watchImages() {
  const fadeIn = (img) => {
    if (img.complete || img.dataset.fade) return;
    img.dataset.fade = '1';
    img.classList.add('img-wait');
    const done = () => {
      img.classList.remove('img-wait');
      img.classList.add('img-in');
      setTimeout(() => img.classList.remove('img-in'), 500);
    };
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', () => img.classList.remove('img-wait'), { once: true });
  };
  new MutationObserver((records) => {
    if (reduceMotion()) return;
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'IMG') fadeIn(n);
        else if (n.firstElementChild) n.querySelectorAll('img').forEach(fadeIn);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}

watchImages();
