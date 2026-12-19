export const MAX_ZOOM = 6;
const TAP_MS = 300;
const DISMISS_PX = 110;

export function zoomAt(v, s, px, py) {
  const k = s / v.s;
  return { s, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

export function clampView(v, w, h, vw, vh) {
  const s = Math.min(Math.max(v.s, 1), MAX_ZOOM);
  const mx = Math.max(0, (w * s - vw) / 2), my = Math.max(0, (h * s - vh) / 2);
  return { s, x: Math.min(Math.max(v.x, -mx), mx), y: Math.min(Math.max(v.y, -my), my) };
}

export function createViewer(dialog, img, { spring, reducedMotion }) {
  const points = new Map();
  let v = { s: 1, x: 0, y: 0 }, gesture = null, lastTap = null, closing = null, downTarget = null;

  const rel = (x, y) => ({ x: x - dialog.clientWidth / 2, y: y - dialog.clientHeight / 2 });
  const clamp = view => clampView(view, img.offsetWidth, img.offsetHeight, dialog.clientWidth, dialog.clientHeight);
  const apply = (smooth = false) => {
    img.classList.toggle('settle', smooth && !reducedMotion());
    img.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
    dialog.classList.toggle('zoomed', v.s > 1.01);
    dialog.style.setProperty('--fade', v.s <= 1.01 ? String(1 - Math.min(Math.abs(v.y) / 360, 0.75)) : '1');
  };
  const reset = smooth => { v = { s: 1, x: 0, y: 0 }; apply(smooth); };
  const pair = () => { const [a, b] = points.values(); return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, m: rel((a.x + b.x) / 2, (a.y + b.y) / 2) }; };

  function begin() {
    if (points.size >= 2) {
      const { d, m } = pair();
      gesture = { kind: 'pinch', d0: d, m0: m, v0: { ...v }, moved: true };
    } else if (points.size === 1) {
      const [p] = points.values();
      gesture = { kind: 'pan', x0: p.x, y0: p.y, v0: { ...v }, moved: false };
    } else gesture = null;
  }

  dialog.addEventListener('pointerdown', e => {
    if (e.target.closest('button') || closing) return;
    if (!points.size) downTarget = e.target;
    dialog.setPointerCapture(e.pointerId);
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
  });
  dialog.addEventListener('pointermove', e => {
    if (!points.has(e.pointerId) || !gesture) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture;
    if (g.kind === 'pinch') {
      if (points.size < 2) return;
      const { d, m } = pair();
      const s = Math.min(Math.max(g.v0.s * d / g.d0, 0.8), MAX_ZOOM + 1);
      v = { s, x: m.x - (g.m0.x - g.v0.x) * s / g.v0.s, y: m.y - (g.m0.y - g.v0.y) * s / g.v0.s };
      return apply();
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.moved && Math.hypot(dx, dy) < 6) return;
    g.moved = true;
    v = g.v0.s > 1.01 ? { s: g.v0.s, x: g.v0.x + dx, y: g.v0.y + dy } : { s: 1, x: 0, y: dy };
    apply();
  });
  const up = e => {
    if (!points.delete(e.pointerId) || !gesture) return;
    const g = gesture;
    if (g.kind === 'pinch') {
      if (points.size) return begin();
      gesture = null;
      v = clamp(v);
      return apply(true);
    }
    gesture = null;
    if (g.moved) {
      if (g.v0.s <= 1.01) return Math.abs(v.y) > DISMISS_PX ? close() : reset(true);
      v = clamp(v);
      return apply(true);
    }
    const now = e.timeStamp;
    if (lastTap && now - lastTap.t < TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      if (v.s > 1.01) return reset(true);
      const p = rel(e.clientX, e.clientY);
      v = clamp(zoomAt(v, 2.5, p.x, p.y));
      return apply(true);
    }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
    if (downTarget === dialog && v.s <= 1.01) close();
  };
  dialog.addEventListener('pointerup', up);
  dialog.addEventListener('pointercancel', up);
  dialog.addEventListener('wheel', e => {
    e.preventDefault();
    const p = rel(e.clientX, e.clientY);
    v = clamp(zoomAt(v, Math.min(Math.max(v.s * Math.exp(-e.deltaY * 0.0015), 1), MAX_ZOOM), p.x, p.y));
    apply();
  }, { passive: false });
  dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });

  async function open(src, alt, from) {
    closing?.cancel();
    closing = null;
    points.clear();
    gesture = lastTap = null;
    img.alt = alt;
    if (img.getAttribute('src') !== src) img.src = src;
    reset(false);
    dialog.showModal();
    dialog.focus();
    await img.decode().catch(() => {});
    if (!dialog.open || reducedMotion()) return;
    const to = img.getBoundingClientRect();
    dialog.animate([{ backgroundColor: 'rgb(4 6 10 / 0)' }, {}], { duration: 260, easing: 'ease-out' });
    if (!from?.width || !to.width) return void img.animate([{ opacity: 0, transform: 'scale(0.92)' }, {}], { duration: 500, easing: spring() });
    const k = Math.max(from.width / to.width, from.height / to.height);
    const dx = from.x + from.width / 2 - (to.x + to.width / 2), dy = from.y + from.height / 2 - (to.y + to.height / 2);
    img.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${k})`, borderRadius: `${17 / k}px` }, { transform: 'none', borderRadius: '0px' }], { duration: 650, easing: spring() });
  }

  function close() {
    if (!dialog.open || closing) return;
    points.clear();
    gesture = null;
    if (reducedMotion()) { dialog.close(); return reset(false); }
    const fade = closing = dialog.animate([{}, { opacity: 0 }], { duration: 200, easing: 'ease-in' });
    img.animate([{}, { transform: `${img.style.transform} scale(0.94)` }], { duration: 200, easing: 'ease-in' });
    fade.finished.then(() => { dialog.close(); reset(false); }, () => {}).finally(() => { if (closing === fade) closing = null; });
  }

  return { open, close, isOpen: () => dialog.open };
}
