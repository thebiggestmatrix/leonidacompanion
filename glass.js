const NS = 'http://www.w3.org/2000/svg';
export const lensSupported = /Chrome\/\d/.test(navigator.userAgent) && CSS.supports('backdrop-filter', 'blur(1px) url(#a)');

let defs, count = 0;

function sdRoundRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - (hw - r), qy = Math.abs(y) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r + Math.min(Math.max(qx, qy), 0);
}

function gradRoundRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - (hw - r), qy = Math.abs(y) - (hh - r);
  let gx, gy;
  if (qx >= 0 || qy >= 0) {
    gx = Math.max(qx, 0); gy = Math.max(qy, 0);
    const l = Math.hypot(gx, gy) || 1;
    gx /= l; gy /= l;
  } else if (qx > qy) { gx = 1; gy = 0; } else { gx = 0; gy = 1; }
  return [Math.sign(x) * gx, Math.sign(y) * gy];
}

export function lensMap(w, h, radius, band, amount) {
  const data = new Uint8ClampedArray(w * h * 4).fill(128);
  const hw = w / 2, hh = h / 2;
  const r = Math.min(radius, hw, hh), gr = Math.min(r * 1.5, hw, hh), b = Math.min(band, hw, hh);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = x + 0.5 - hw, cy = y + 0.5 - hh;
      const depth = -Math.min(sdRoundRect(cx, cy, hw, hh, r), 0);
      if (depth >= b) continue;
      const t = 1 - depth / b;
      const k = 1 - Math.sqrt(1 - t * t);
      let [gx, gy] = gradRoundRect(cx, cy, hw, hh, gr);
      const cl = Math.hypot(cx, cy) || 1;
      gx += cx / cl; gy += cy / cl;
      const gl = Math.hypot(gx, gy) || 1;
      const i = (y * w + x) * 4;
      data[i] = 128 - 127 * k * gx / gl;
      data[i + 1] = 128 - 127 * k * gy / gl;
    }
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return data;
}

function render(el, filter, image, map, { band, amount }) {
  const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
  if (!w || !h || (filter.dataset.size === `${w}x${h}`)) return;
  filter.dataset.size = `${w}x${h}`;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(lensMap(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, band, amount), w, h), 0, 0);
  for (const node of [filter, image]) { node.setAttribute('width', w); node.setAttribute('height', h); }
  image.setAttribute('href', c.toDataURL());
  map.setAttribute('scale', String(amount * 2));
}

export function lens(el, opts = {}) {
  if (!lensSupported || el.dataset.lens) return;
  const o = { band: 24, amount: 24, ...opts };
  if (!defs) {
    defs = document.createElementNS(NS, 'svg');
    defs.setAttribute('class', 'lens-defs');
    defs.setAttribute('aria-hidden', 'true');
    document.body.append(defs);
  }
  const id = `lens-${++count}`;
  const filter = document.createElementNS(NS, 'filter');
  for (const [k, v] of Object.entries({ id, x: 0, y: 0, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(k, v);
  const image = document.createElementNS(NS, 'feImage');
  for (const [k, v] of Object.entries({ x: 0, y: 0, preserveAspectRatio: 'none', result: 'map' })) image.setAttribute(k, v);
  const map = document.createElementNS(NS, 'feDisplacementMap');
  for (const [k, v] of Object.entries({ in: 'SourceGraphic', in2: 'map', xChannelSelector: 'R', yChannelSelector: 'G' })) map.setAttribute(k, v);
  filter.append(image, map);
  defs.append(filter);
  el.dataset.lens = id;
  let queued = false;
  const update = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; render(el, filter, image, map, o); });
  };
  new ResizeObserver(update).observe(el);
  update();
  el.style.setProperty('--lens', `url(#${id})`);
}
