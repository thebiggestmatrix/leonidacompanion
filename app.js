import { CATEGORIES, ID_PATTERN, TILE_URL, GTADB_GROUP, GROUP_ORDER, VEHICLE_GROUP_PREFIX, isDefaultOn, parseLandmarks, parseGtavimap, search } from './data.js';
import { loadVisited, saveVisited, loadChecklist, saveChecklist, stats, exportProgress, parseImport, MAX_IMPORT_BYTES } from './progress.js';
import { lang, t, translatePage, saveLang } from './i18n.js';
import { lens } from './glass.js';
import { createViewer } from './viewer.js';
import { parseSave, mergeSaveProgress, MAX_SAVE_BYTES } from './save.js';

const PHOTO_BASE = 'https://raw.githubusercontent.com/rolux/gtadb.org/main/map/photos/6/';
const ENABLED_KEY = 'gtacompanion.categories.v1';
const PANEL_KEY = 'gtacompanion.panel.v1';
const ACCENT = '#ff4f6d';
const $ = id => document.getElementById(id);
const places = n => t('places', n);
const num = n => n.toLocaleString(lang);
const native = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins : null;

const state = {
  all: [],
  byId: new Map(),
  byCat: new Map(),
  layers: new Map(),
  cats: new Map(),
  groups: [],
  visited: loadVisited(localStorage),
  checklist: loadChecklist(localStorage),
  enabled: new Set(),
  show: 'all',
  selected: null,
  photo: 'ig',
};
const icons = new Map();
const tints = new Map();
const sprites = new Map();
const checklistUniverse = new Map();
let robbery = { labels: {}, regions: {} };
let saveIndex;
let pendingSave;
let saveImportId = 0;
const CANVAS_SCALE = L.Browser.retina ? 2 : 1;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function tinted(name, color) {
  const key = `${name}|${color}`;
  if (tints.has(key)) return tints.get(key);
  const img = icons.get(name);
  if (!img?.naturalWidth) return null;
  const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(img, 0, 0);
  c.url = c.toDataURL();
  tints.set(key, c);
  return c;
}

function sprite(name, color, r, done, dimmed) {
  const key = `${name}|${color}|${r}|${done}|${dimmed}`;
  const cached = sprites.get(key);
  if (cached) return cached;
  const blur = Math.max(3, r * 0.45), drop = Math.max(1, r * 0.14);
  const half = Math.ceil((r + 2) * CANVAS_SCALE + blur + drop);
  const c = Object.assign(document.createElement('canvas'), { width: half * 2, height: half * 2 });
  const g = c.getContext('2d');
  g.translate(half, half);
  g.scale(CANVAS_SCALE, CANVAS_SCALE);
  g.imageSmoothingQuality = 'high';
  g.save();
  g.globalAlpha = dimmed ? 0.42 : 1;
  if (color) {
    g.beginPath();
    g.arc(0, 0, r * 0.94, 0, Math.PI * 2);
    g.fillStyle = 'rgb(12 14 18 / 0.5)';
    g.fill();
    g.lineWidth = 1;
    g.strokeStyle = 'rgb(255 255 255 / 0.24)';
    g.stroke();
  }
  g.shadowColor = 'rgb(3 6 12 / 0.55)';
  g.shadowBlur = blur;
  g.shadowOffsetY = drop;
  const img = color ? tinted(name, color) : icons.get(name);
  if (img?.width) {
    g.drawImage(img, -r, -r, r * 2, r * 2);
  } else {
    g.beginPath();
    g.arc(0, 0, r * 0.55, 0, Math.PI * 2);
    g.fillStyle = '#f2f2f2';
    g.fill();
  }
  g.restore();
  if (done) {
    const at = r * 0.68, br = Math.max(4, r * 0.34);
    g.beginPath();
    g.arc(at, at, br, 0, Math.PI * 2);
    g.fillStyle = ACCENT;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = '#0c0e12';
    g.stroke();
    g.beginPath();
    g.moveTo(at - br * 0.42, at + br * 0.02);
    g.lineTo(at - br * 0.08, at + br * 0.38);
    g.lineTo(at + br * 0.46, at - br * 0.34);
    g.lineWidth = Math.max(1.4, br * 0.3);
    g.strokeStyle = '#ffffff';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke();
  }
  sprites.set(key, c);
  return c;
}

const sized = {
  _project() {
    this._radius = this.options.radius = radiusFor(this.options.m);
    L.CircleMarker.prototype._project.call(this);
  },
};
const DotMarker = L.CircleMarker.extend(sized);
const IconMarker = L.CircleMarker.extend({
  ...sized,
  _updateBounds() {
    const r = this._radius + 6 + this._clickTolerance();
    this._pxBounds = new L.Bounds(this._point.subtract([r, r]), this._point.add([r, r]));
  },
  _updatePath() { this._renderer._drawIcon(this); },
});

L.Canvas.include({
  _drawIcon(layer) {
    if (!this._drawing || layer._empty()) return;
    const ctx = this._ctx, p = layer._point, r = layer._radius, o = layer.options;
    const img = sprite(o.icon, o.tint, r, !!o.done, !!o.done && !o.selected);
    const size = img.width / CANVAS_SCALE;
    ctx.drawImage(img, Math.round((p.x - size / 2) * CANVAS_SCALE) / CANVAS_SCALE, Math.round((p.y - size / 2) * CANVAS_SCALE) / CANVAS_SCALE, size, size);
    if (o.selected) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.shadowColor = 'rgb(3 6 12 / 0.55)';
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.restore();
    }
  },
});

const crs = L.extend({}, L.CRS.Simple, { transformation: new L.Transformation(1 / 32, 512, -1 / 32, 512) });
const map = L.map('map', { crs, minZoom: 1, maxZoom: 8, zoomControl: false, attributionControl: false, preferCanvas: true, zoomSnap: 0.5 });
lens(L.control.zoom({ position: 'bottomright', zoomInTitle: t('zoomIn'), zoomOutTitle: t('zoomOut') }).addTo(map).getContainer());
L.tileLayer(TILE_URL, {
  minZoom: 0, maxNativeZoom: 6, maxZoom: 8, noWrap: true,
  bounds: [[-16384, -16384], [16384, 16384]],
  errorTileUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==',
}).addTo(map);
const renderer = L.canvas({ padding: 0.15, tolerance: 4 });
const layer = L.layerGroup().addTo(map);

const iconSize = () => { const z = map.getZoom(); return z < 2 ? 6 : z < 4 ? 8 : z < 6 ? 10.5 : 13; };
const dotSize = () => { const z = map.getZoom(); return z < 3 ? 2.5 : z < 5 ? 4 : 6.5; };

function radiusFor(m) {
  const selected = m.id === state.selected;
  return m.icon ? iconSize() + (m.tint ? 2 : 0) + (selected ? 3 : 0) : dotSize() + (selected ? 4 : 0);
}

const completionItems = m => m.checklist?.filter(g => g.kind !== 'challenges').flatMap(g => g.items) ?? [];
const isTrackable = m => completionItems(m).length > 0;
const markerComplete = m => {
  const items = completionItems(m);
  return items.length ? items.every(it => state.checklist.has(it.key)) : state.visited.has(m.id);
};

function formatPar(ms) {
  const min = Math.floor(ms / 60000);
  const sec = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const rest = ms % 1000;
  return `${min}:${sec}${rest ? '.' + String(rest).padStart(3, '0') : ''}`;
}

function checklistLabel(item) {
  let label = item.label;
  if (item.level) label = t('checkLevel', item.level, label);
  if (item.parTimeMs) label += ` · ${formatPar(item.parTimeMs)}`;
  return label;
}

function summaryText(kind, done, total) {
  if (kind === 'missions') return t('checkMissions', done, total);
  if (kind === 'vehicles') return t('checkVehicles', done, total);
  if (kind === 'events') return t('checkEvents', done, total);
  return '';
}

function checklistSections(m) {
  const sections = [];
  const groups = m.checklist ?? [];
  if (m.category === 'top_fun_drones') {
    const missions = groups.find(g => g.kind === 'missions');
    const challenges = groups.find(g => g.kind === 'challenges');
    if (missions || challenges) {
      const rows = [];
      for (const item of missions?.items ?? []) {
        const par = challenges?.items.find(p => p.level === item.level);
        rows.push(par ? [item, { ...par, level: undefined }] : [item]);
      }
      sections.push({ kind: 'drone', items: rows });
    }
  } else {
    for (const g of groups) sections.push({ kind: g.kind, items: g.items.map(it => [it]) });
  }
  const info = robbery.regions?.[m.id];
  if (info) {
    const safeVals = (info.valuables ?? []).filter(v => v.safe);
    const bank = m.category === 'native_region_banks' || m.category === 'big_banks';
    const rows = [];
    for (const target of ['cashRegisters', 'cashDrawers', 'safes', 'vaults', 'depositBoxes']) {
      if (!(info[target] > 0)) continue;
      if (target === 'safes' && safeVals.length) continue;
      if (target === 'depositBoxes' && bank) continue;
      rows.push([{ key: `robbery:${m.id}:${target}`, label: robbery.labels[target] }]);
    }
    for (const v of info.valuables ?? []) {
      const key = v.safe && safeVals.length === 1 ? `robbery:${m.id}:safes` : `robbery:${m.id}:${v.id}`;
      rows.push([{ key, label: v.label }]);
    }
    if (rows.length) sections.push({ kind: 'robbery', items: rows });
  }
  return sections;
}

function buildChecklistUniverse() {
  checklistUniverse.clear();
  for (const m of state.all) {
    for (const g of m.checklist ?? []) {
      for (const item of g.items) checklistUniverse.set(item.key, { type: 'marker', markerId: m.id, category: m.category, kind: g.kind });
    }
  }
  for (const [region, info] of Object.entries(robbery.regions ?? {})) {
    const marker = state.byId.get(region);
    if (!marker) continue;
    const safeVals = (info.valuables ?? []).filter(v => v.safe);
    const bank = marker.category === 'native_region_banks' || marker.category === 'big_banks';
    for (const target of ['cashRegisters', 'cashDrawers', 'safes', 'vaults', 'depositBoxes']) {
      if (!(info[target] > 0)) continue;
      if (target === 'safes' && safeVals.length) continue;
      if (target === 'depositBoxes' && bank) continue;
      checklistUniverse.set(`robbery:${region}:${target}`, { type: 'robbery', markerId: region, target, label: robbery.labels[target] });
    }
    for (const v of info.valuables ?? []) {
      const key = v.safe && safeVals.length === 1 ? `robbery:${region}:safes` : `robbery:${region}:${v.id}`;
      checklistUniverse.set(key, { type: 'robbery', markerId: region, label: v.label });
    }
  }
}

function styleFor(m) {
  const selected = m.id === state.selected, done = markerComplete(m), radius = radiusFor(m);
  if (m.icon) return { radius, done, selected };
  const color = state.cats.get(m.category).color;
  if (selected) return { radius, color: '#ffffff', weight: 3, fillColor: color, fillOpacity: 1 };
  if (done) return { radius, color, weight: 2, fillColor: '#0c0e12', fillOpacity: 0.85 };
  return { radius, color: '#0c0e12', weight: 1.5, fillColor: color, fillOpacity: 1 };
}

function isShown(m) {
  if (m.id === state.selected) return true;
  if (!state.enabled.has(m.category)) return false;
  if (state.show === 'todo') return !markerComplete(m);
  if (state.show === 'done') return markerComplete(m);
  return true;
}

function refreshMarker(m) {
  const l = state.layers.get(m.id);
  const s = styleFor(m);
  l.setStyle(s);
  if (l.getRadius() !== s.radius) l.setRadius(s.radius);
  if (isShown(m)) layer.addLayer(l);
  else layer.removeLayer(l);
}

function refreshMarkers(list = state.all) {
  for (const m of list) refreshMarker(m);
  renderStats();
}

function saveEnabled() {
  try { localStorage.setItem(ENABLED_KEY, JSON.stringify([...state.enabled])); } catch {}
}

function loadEnabled() {
  try {
    const ids = JSON.parse(localStorage.getItem(ENABLED_KEY));
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string' && state.cats.has(id)));
  } catch {}
  return new Set([...state.cats.values()].filter(c => isDefaultOn(c.group)).map(c => c.id));
}

function setCategories(ids, on) {
  for (const id of ids) on ? state.enabled.add(id) : state.enabled.delete(id);
  saveEnabled();
  refreshMarkers(ids.flatMap(id => state.byCat.get(id) ?? []));
  syncChecks();
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function iconEl(cat, tint = cat.color) {
  if (cat.icon) {
    const img = el('img', 'cat-icon');
    img.src = (tint && tinted(cat.icon, tint)?.url) || `media/icons/${cat.icon}.png`;
    img.alt = '';
    img.width = img.height = 20;
    return img;
  }
  const s = el('span', 'swatch');
  s.style.setProperty('--c', cat.color);
  s.setAttribute('aria-hidden', 'true');
  return s;
}

function groupBlock(group) {
  const details = el('details', 'group');
  details.dataset.group = group.id;
  const summary = el('summary');
  const check = el('input');
  check.type = 'checkbox';
  check.className = 'group-check';
  check.setAttribute('aria-label', t('groupAll', group.name));
  check.addEventListener('change', () => setCategories(group.cats.map(c => c.id), check.checked));
  summary.append(check, el('span', 'group-name', group.name), el('span', 'group-count'));
  const list = el('ul', 'categories');
  for (const c of group.cats) {
    const li = el('li');
    li.dataset.cat = c.id;
    const label = el('label', 'cat');
    const input = el('input');
    input.type = 'checkbox';
    input.dataset.cat = c.id;
    input.addEventListener('change', () => setCategories([c.id], input.checked));
    label.append(input, iconEl(c), el('span', 'cat-name', c.name), el('span', 'cat-count'));
    li.append(label);
    list.append(li);
  }
  details.append(summary, list);
  return details;
}

function renderSidebar() {
  const root = $('categories');
  const main = state.groups.filter(g => g.id !== GTADB_GROUP.id && !g.id.startsWith(VEHICLE_GROUP_PREFIX));
  const vehicles = state.groups.filter(g => g.id.startsWith(VEHICLE_GROUP_PREFIX));
  const gtadb = state.groups.filter(g => g.id === GTADB_GROUP.id);
  const nodes = main.map(groupBlock);
  if (vehicles.length) {
    const section = el('details', 'group section');
    section.dataset.section = 'vehicles';
    const summary = el('summary');
    const check = el('input');
    check.type = 'checkbox';
    check.className = 'group-check';
    check.setAttribute('aria-label', t('vehiclesAll'));
    const ids = vehicles.flatMap(g => g.cats.map(c => c.id));
    check.addEventListener('change', () => setCategories(ids, check.checked));
    summary.append(check, el('span', 'group-name', t('vehicles')), el('span', 'group-count'));
    const inner = el('div', 'section-body');
    inner.append(...vehicles.map(groupBlock));
    section.append(summary, inner);
    section.groupIds = ids;
    nodes.push(section);
  }
  nodes.push(...gtadb.map(groupBlock));
  root.replaceChildren(...nodes);
  syncChecks();
}

function syncChecks() {
  for (const input of $('categories').querySelectorAll('input[data-cat]')) input.checked = state.enabled.has(input.dataset.cat);
  for (const block of $('categories').querySelectorAll('details')) {
    const ids = block.groupIds ?? [...block.querySelectorAll(':scope > ul input[data-cat]')].map(i => i.dataset.cat);
    const on = ids.filter(id => state.enabled.has(id)).length;
    const check = block.querySelector(':scope > summary .group-check');
    check.checked = on === ids.length && on > 0;
    check.indeterminate = on > 0 && on < ids.length;
  }
  renderStats();
}

function renderStats() {
  const per = stats(state.all, markerComplete, [...state.cats.keys()]);
  let done = 0, total = 0;
  for (const [id, s] of per) if (state.enabled.has(id)) { done += s.done; total += s.total; }
  for (const li of $('categories').querySelectorAll('li[data-cat]')) {
    const s = per.get(li.dataset.cat);
    li.querySelector('.cat-count').textContent = `${num(s.done)} / ${num(s.total)}`;
  }
  for (const block of $('categories').querySelectorAll('details')) {
    const ids = block.groupIds ?? [...block.querySelectorAll(':scope > ul li[data-cat]')].map(li => li.dataset.cat);
    let d = 0, tt = 0;
    for (const id of ids) { const s = per.get(id); d += s.done; tt += s.total; }
    block.querySelector(':scope > summary .group-count').textContent = `${num(d)} / ${num(tt)}`;
  }
  $('overall-done').textContent = num(done);
  $('overall-total').textContent = num(total);
  $('overall-bar').style.transform = `scaleX(${total ? done / total : 0})`;
  $('status').textContent = total ? t('percent', ((done / total) * 100).toLocaleString(lang, { maximumFractionDigits: 1 })) : t('pickCategory');
}

function toast(text) {
  const box = $('toast');
  ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(box);
  box.showPopover?.();
  box.getBoundingClientRect();
  box.textContent = text;
  box.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.remove('show'), 3200);
}

function persist() {
  if (!saveVisited(localStorage, state.visited)) {
    toast(t('saveFailed'));
    return false;
  }
  return true;
}

function persistChecklist() {
  if (!saveChecklist(localStorage, state.checklist)) {
    toast(t('saveFailed'));
    return false;
  }
  return true;
}

function refreshChecklistSummaries(m) {
  const sections = checklistSections(m);
  const blocks = $('card-checklist').querySelectorAll('.check-group');
  sections.forEach((section, i) => {
    const heading = blocks[i]?.querySelector('.check-summary');
    if (!heading || section.kind === 'drone' || section.kind === 'robbery' || section.kind === 'challenges') return;
    const items = section.items.flat();
    heading.textContent = summaryText(section.kind, items.filter(it => state.checklist.has(it.key)).length, items.length);
  });
}

function toggleChecklist(m, key, checked) {
  if (checked) state.checklist.add(key); else state.checklist.delete(key);
  persistChecklist();
  refreshMarker(m);
  refreshChecklistSummaries(m);
  renderStats();
  renderResults();
}

function renderCardChecklist(m) {
  const root = $('card-checklist');
  const sections = checklistSections(m);
  root.hidden = !sections.length;
  if (!sections.length) { root.replaceChildren(); return; }
  root.replaceChildren(...sections.map(section => {
    const block = el('section', 'check-group');
    const items = section.items.flat();
    if (section.kind === 'robbery') {
      block.append(el('p', 'check-summary', t('robberies')));
    } else if (section.kind === 'challenges') {
      block.append(el('p', 'check-summary', t('checkChallenge')));
    } else if (section.kind !== 'drone' && !(m.id.startsWith('race_meet_') && section.kind === 'missions')) {
      block.append(el('p', 'check-summary', summaryText(section.kind, items.filter(it => state.checklist.has(it.key)).length, items.length)));
    }
    const list = el('ul', 'check-list');
    for (const row of section.items) {
      const li = el('li', 'check-row');
      for (const item of row) {
        const label = el('label', 'check-item');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = state.checklist.has(item.key);
        input.addEventListener('change', () => toggleChecklist(m, item.key, input.checked));
        label.append(input, el('span', null, checklistLabel(item)));
        li.append(label);
      }
      list.append(li);
    }
    block.append(list);
    return block;
  }));
}

function saveCountLabel(key) {
  if (key === 'stick_ups') return t('saveStickUps');
  if (key === 'stick_ups_robbed') return t('saveStickUpsRobbed');
  if (key === 'smash_n_grabs') return t('saveSmashGrabs');
  if (key === 'smash_n_grabs_robbed') return t('saveSmashGrabsRobbed');
  if (key === 'operation_valuables') return t('saveValuables');
  if (key === 'stunt_challenges') return `${state.cats.get('native_stunt_jumps')?.name ?? key} · ${t('checkChallenge')}`;
  if (key === 'drone_challenges') return `${state.cats.get('top_fun_drones')?.name ?? key} · ${t('checkChallenge')}`;
  if (key.startsWith('robbery_loot_')) {
    const target = key.slice('robbery_loot_'.length);
    return `${t('robberies')} · ${robbery.labels[target] ?? target}`;
  }
  return state.cats.get(key)?.name ?? key;
}

async function importSaveFile(file) {
  const ticket = ++saveImportId;
  if (file.size > MAX_SAVE_BYTES) { toast(t('saveInvalid')); return; }
  let parsed;
  try {
    saveIndex ??= await loadJson('data/gtavi-save-index.json');
    parsed = parseSave(new Uint8Array(await file.arrayBuffer()), saveIndex);
  } catch {
    if (ticket === saveImportId) toast(t('saveInvalid'));
    return;
  }
  if (ticket !== saveImportId) return;
  const supported = new Map();
  for (const [id, done] of parsed.markers) if (state.byId.has(id)) supported.set(id, done);
  const supportedChecklist = new Map();
  for (const [key, done] of parsed.checklist) if (checklistUniverse.has(key)) supportedChecklist.set(key, done);
  if (!supported.size && !supportedChecklist.size) { toast(t('saveInvalid')); return; }
  const markerMerge = mergeSaveProgress(state.visited, supported);
  const checklistMerge = mergeSaveProgress(state.checklist, supportedChecklist);
  pendingSave = {
    nextVisited: markerMerge.next,
    nextChecklist: checklistMerge.next,
    count: supported.size + supportedChecklist.size,
  };
  $('save-filename').textContent = file.name;
  $('save-added').textContent = num(markerMerge.added + checklistMerge.added);
  $('save-removed').textContent = num(markerMerge.removed + checklistMerge.removed);
  const rows = [...parsed.counts].map(([key, s]) => ({
    name: saveCountLabel(key),
    done: s.done,
    total: s.total,
    linked: s.linked,
  })).sort((a, b) => a.name.localeCompare(b.name, lang));
  $('save-summary').replaceChildren(...rows.map(s => {
    const li = el('li');
    const label = el('span', null, s.name);
    if (s.linked !== undefined && s.linked < s.total) label.append(el('small', 'save-linked', t('saveLinked', num(s.linked))));
    li.append(label, el('strong', null, `${num(s.done)}/${num(s.total)}`));
    return li;
  }));
  $('save-details').open = false;
  $('save-apply').disabled = false;
  $('save-dialog').showModal();
}

function applySave() {
  if (!pendingSave) return;
  const { nextVisited, nextChecklist, count } = pendingSave;
  pendingSave = null;
  state.visited = nextVisited;
  state.checklist = nextChecklist;
  const savedVisited = persist();
  const savedChecklist = persistChecklist();
  refreshMarkers();
  renderCard();
  renderResults();
  $('save-dialog').close();
  if (savedVisited && savedChecklist) toast(t('saveApplied', num(count)));
}

function toggleVisited(id) {
  state.visited.has(id) ? state.visited.delete(id) : state.visited.add(id);
  persist();
  refreshMarker(state.byId.get(id));
  renderStats();
  if (state.selected === id) renderCard();
  renderResults();
}

function setPhoto(m, kind) {
  state.photo = kind;
  const img = $('card-img');
  img.hidden = false;
  img.closest('figure').classList.remove('missing');
  if (kind === 'shot') {
    img.src = `media/shots/${m.shot}`;
    img.alt = t('inGame', m.name);
  } else {
    img.src = `${PHOTO_BASE}${m.id},${kind}.jpg`;
    img.alt = kind === 'ig' ? t('inGame', m.name) : t('realLife', m.rlAddress || m.name);
  }
  for (const b of $('photo-tabs').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
}

let cardExit = null;
function hideCard() {
  const card = $('card');
  if (card.hidden || cardExit) return;
  if (reducedMotion()) { card.hidden = true; return; }
  cardExit = card.animate([{}, { opacity: 0, transform: isMobile() ? 'translateY(48px) scale(0.95)' : 'translate(14px, -4px) scale(0.94)' }], { duration: 200, easing: 'cubic-bezier(0.4, 0, 1, 1)' });
  cardExit.finished.then(() => { card.hidden = true; }, () => {}).finally(() => { cardExit = null; });
}

function renderCard() {
  const m = state.byId.get(state.selected);
  const card = $('card');
  if (!m) { hideCard(); return; }
  cardExit?.cancel();
  const done = markerComplete(m);
  const cat = state.cats.get(m.category);
  const chip = el('span', 'chip');
  chip.append(iconEl(cat, m.tint), el('span', null, cat.name));
  $('card-meta').replaceChildren(chip, ...(m.enterable ? [el('span', 'chip', t('enterable'))] : []));
  $('card-title').textContent = m.name;
  $('card-area').textContent = m.desc ?? m.area ?? '';
  const rl = $('card-rl');
  rl.replaceChildren();
  if (m.code) rl.append(t('doorCode'), el('strong', 'code', m.code));
  if (m.rlAddress) {
    rl.append(t('rlPrefix'));
    if (m.rlCoords) {
      const a = el('a', null, m.rlAddress);
      a.href = `https://www.google.com/maps/search/?api=1&query=${m.rlCoords[0]},${m.rlCoords[1]}`;
      a.target = '_blank';
      a.rel = 'noopener';
      rl.append(a);
    } else rl.append(m.rlAddress);
  }
  const verb = cat.collectible ? [t('collected'), t('markCollected')] : [t('completed'), t('markCompleted')];
  const visit = $('card-visit');
  visit.hidden = isTrackable(m);
  visit.setAttribute('aria-pressed', String(done));
  visit.replaceChildren(el('i', `ico ${done ? 'ico-check-circle' : 'ico-circle'}`), el('span', null, done ? verb[0] : verb[1]));
  visit.firstChild.setAttribute('aria-hidden', 'true');
  renderCardChecklist(m);

  const kinds = m.shot ? ['shot'] : [m.igPhoto && 'ig', m.rlPhoto && 'rl'].filter(Boolean);
  $('card-photo').hidden = !kinds.length;
  $('photo-tabs').replaceChildren(...(kinds.length > 1 ? kinds : []).map(k => {
    const b = el('button', null, k === 'ig' ? t('tabGame') : t('tabReal'));
    b.type = 'button';
    b.dataset.kind = k;
    b.addEventListener('click', () => setPhoto(m, k));
    return b;
  }));
  if (kinds.length) setPhoto(m, kinds.includes(state.photo) ? state.photo : kinds[0]);
  card.hidden = false;
}

function select(id, { fly = false } = {}) {
  const prev = state.selected;
  const m = state.byId.get(id);
  state.selected = m ? id : null;
  if (prev && state.byId.has(prev)) refreshMarker(state.byId.get(prev));
  if (!m) {
    hideCard();
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    return;
  }
  refreshMarker(m);
  state.layers.get(id).bringToFront();
  if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  if (fly) {
    const z = Math.max(map.getZoom(), 5);
    const p = map.project([m.y, m.x], z).add([0, isMobile() ? innerHeight * 0.3 : 0]);
    map.flyTo(map.unproject(p, z), z, { duration: reducedMotion() ? 0 : 0.9 });
  }
  renderCard();
}

function renderResults() {
  const q = $('q').value;
  const list = $('results');
  const browsing = !q.trim();
  list.hidden = browsing;
  $('browse').hidden = !browsing;
  if (browsing) return;
  const hits = search(state.all, q);
  if (!hits.length) {
    list.replaceChildren(el('li', 'empty', t('noResults', q.trim())));
    return;
  }
  list.replaceChildren(...hits.map(m => {
    const li = el('li');
    const b = el('button', 'result');
    b.type = 'button';
    const text = el('span', 'result-text');
    const cat = state.cats.get(m.category);
    text.append(el('span', 'result-name', m.name), el('span', 'result-area', m.area || cat.name));
    b.append(iconEl(cat, m.tint), text);
    if (markerComplete(m)) {
      const done = el('i', 'ico ico-check-circle done');
      done.setAttribute('aria-label', t('doneLabel'));
      b.append(done);
    }
    b.addEventListener('click', () => { select(m.id, { fly: true }); closePanelOnMobile(); });
    li.append(b);
    return li;
  }));
}

function confirmAsk(title, text, okLabel) {
  const dlg = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

const isMobile = () => matchMedia('(max-width: 767px)').matches;

function closePanelOnMobile() {
  if (isMobile()) setPanel(false);
}

function setPanel(open) {
  $('panel').classList.toggle('open', open);
  $('panel-toggle').setAttribute('aria-expanded', String(open));
}

const panelHidden = () => document.body.classList.contains('panel-hidden');

function setPanelHidden(hidden) {
  document.body.classList.toggle('panel-hidden', hidden);
  try { localStorage.setItem(PANEL_KEY, hidden ? 'hidden' : 'shown'); } catch {}
}

function loadPanelHidden() {
  try { return localStorage.getItem(PANEL_KEY) === 'hidden'; } catch { return false; }
}

function wireSheet() {
  const panel = $('panel'), head = panel.querySelector('.panel-head');
  let drag = null;
  head.addEventListener('pointerdown', e => {
    if (!isMobile() || e.button || e.target.closest('button')) return;
    const range = panel.offsetHeight - parseFloat(getComputedStyle(panel).getPropertyValue('--peek'));
    drag = { y0: e.clientY, base: panel.classList.contains('open') ? 0 : range, range, y: e.clientY, t: e.timeStamp, v: 0, moved: false };
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    if (!drag.moved && Math.abs(dy) < 6) return;
    if (!drag.moved) { drag.moved = true; panel.classList.add('dragging'); }
    drag.v = (e.clientY - drag.y) / Math.max(e.timeStamp - drag.t, 1);
    drag.y = e.clientY;
    drag.t = e.timeStamp;
    let pos = drag.base + dy;
    if (pos < 0) pos /= 4;
    if (pos > drag.range) pos = drag.range + (pos - drag.range) / 4;
    drag.pos = pos;
    panel.style.transform = `translateY(${pos}px)`;
  });
  const end = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    panel.classList.remove('dragging');
    panel.style.transform = '';
    if (!d.moved) return setPanel(!panel.classList.contains('open'));
    setPanel(d.v < -0.35 ? true : d.v > 0.35 ? false : d.pos < d.range / 2);
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
}

function fitPeek() {
  const panel = $('panel');
  const peek = panel.querySelector('.search').getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 14;
  document.documentElement.style.setProperty('--peek', `${Math.ceil(peek)}px`);
}

function wireViewer() {
  const spring = () => {
    const s = getComputedStyle(document.documentElement).getPropertyValue('--spring').trim();
    return CSS.supports('transition-timing-function', s) ? s : 'ease-out';
  };
  const viewer = createViewer($('viewer'), $('viewer-img'), { spring, reducedMotion });
  const zoom = () => {
    const img = $('card-img');
    if (!img.hidden && img.naturalWidth) viewer.open(img.currentSrc, img.alt, img.getBoundingClientRect());
  };
  $('card-img').addEventListener('click', zoom);
  $('photo-zoom').addEventListener('click', zoom);
  $('viewer-close').addEventListener('click', viewer.close);
  return viewer;
}

function wireUi() {
  wireSheet();
  document.body.classList.toggle('panel-hidden', loadPanelHidden());
  const viewer = wireViewer();
  const peekWatch = new ResizeObserver(fitPeek);
  for (const node of $('panel').querySelectorAll('.panel-head, .overall, .search')) peekWatch.observe(node);
  for (const node of document.querySelectorAll('.glass')) lens(node, { band: 34, amount: 40 });
  for (const node of document.querySelectorAll('.glass-ctl, .toast')) lens(node);
  document.addEventListener('change', e => {
    const seg = e.target.closest('.seg');
    if (!seg || reducedMotion()) return;
    seg.classList.remove('moving');
    void seg.offsetWidth;
    seg.classList.add('moving');
  });
  let typing;
  $('q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(renderResults, 120); });
  $('q').addEventListener('keydown', e => {
    if (e.key === 'Enter') $('results').querySelector('button')?.click();
    if (e.key === 'Escape') { $('q').value = ''; renderResults(); }
  });
  $('q').addEventListener('focus', () => setPanel(true));
  for (const r of document.querySelectorAll('input[name="show"]')) r.addEventListener('change', () => { state.show = r.value; refreshMarkers(); });
  $('panel-toggle').addEventListener('click', () => setPanel(!$('panel').classList.contains('open')));
  $('panel-hide').addEventListener('click', () => { setPanelHidden(true); $('panel-show').focus(); });
  $('panel-show').addEventListener('click', () => { setPanelHidden(false); $('panel-hide').focus(); });
  $('settings-open').addEventListener('click', () => $('settings').showModal());
  $('settings-close').addEventListener('click', () => $('settings').close());
  $('settings').addEventListener('click', e => { if (e.target === $('settings')) $('settings').close(); });
  for (const r of document.querySelectorAll('input[name="lang"]')) {
    r.checked = r.value === lang;
    r.addEventListener('change', () => { if (saveLang(localStorage, r.value)) location.reload(); });
  }
  $('card-close').addEventListener('click', () => select(null));
  $('card-visit').addEventListener('click', () => toggleVisited(state.selected));
  $('card-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast(t('linkCopied'));
    } catch {
      toast(t('copyFailed'));
    }
  });
  $('card-img').addEventListener('error', e => {
    e.target.hidden = true;
    e.target.closest('figure').classList.add('missing');
  });

  $('export').addEventListener('click', async () => {
    const name = `leonida-progress-${new Date().toISOString().slice(0, 10)}.json`;
    const text = exportProgress(state.visited, state.checklist);
    if (native) {
      try {
        const { uri } = await native.Filesystem.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
        await native.Share.share({ title: t('shareTitle'), files: [uri] });
      } catch (err) {
        if (!/cancel/i.test(err?.message)) toast(t('exportFailed'));
      }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('save-import').addEventListener('click', () => $('save-file').click());
  $('save-file').addEventListener('change', e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) importSaveFile(file);
  });
  $('save-apply').addEventListener('click', applySave);
  $('save-close').addEventListener('click', () => $('save-dialog').close());
  $('save-cancel').addEventListener('click', () => $('save-dialog').close());
  $('save-dialog').addEventListener('click', e => { if (e.target === $('save-dialog')) $('save-dialog').close(); });
  $('settings').addEventListener('close', () => { saveImportId++; });
  let dragDepth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const canDrop = () => !document.querySelector('dialog[open]');
  const hideDrop = () => { dragDepth = 0; $('save-drop').hidden = true; };
  document.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (!canDrop()) return;
    dragDepth++;
    $('save-drop').hidden = false;
  });
  document.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none';
  });
  document.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('save-drop').hidden = true;
  });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hideDrop();
    if (!canDrop()) return;
    const files = e.dataTransfer.files;
    if (files.length === 1) importSaveFile(files[0]);
    else toast(t('saveDropOne'));
  });
  window.addEventListener('blur', hideDrop);
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('too-big');
      const ids = parseImport(await file.text());
      const ok = await confirmAsk(t('replaceTitle'), t('replaceText', places(state.visited.size), places(ids.visited.size)), t('replace'));
      if (!ok) return;
      state.visited = ids.visited;
      state.checklist = ids.checklist;
      const savedVisited = persist();
      const savedChecklist = persistChecklist();
      refreshMarkers();
      renderCard();
      if (savedVisited && savedChecklist) toast(t('imported', places(ids.visited.size)));
    } catch (err) {
      toast(t('importFailed', t(`import.${err.message}`) ?? err.message));
    }
  });
  $('reset').addEventListener('click', async () => {
    if (!state.visited.size && !state.checklist.size) return toast(t('nothingToClear'));
    const ok = await confirmAsk(t('clearTitle'), t('clearText', places(state.visited.size)), t('reset'));
    if (!ok) return;
    state.visited = new Set();
    state.checklist = new Set();
    const savedVisited = persist();
    const savedChecklist = persistChecklist();
    refreshMarkers();
    renderCard();
    if (savedVisited && savedChecklist) toast(t('cleared'));
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hideDrop();
    if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); if (panelHidden()) setPanelHidden(false); $('q').focus(); }
    if (e.key === 'Escape' && document.activeElement !== $('q') && !$('confirm').open && !$('settings').open && !$('viewer').open && !$('save-dialog').open) select(null);
  });
  native?.App.addListener('backButton', () => {
    if (viewer.isOpen()) viewer.close();
    else if ($('save-dialog').open) $('save-dialog').close();
    else if ($('confirm').open) $('confirm').close();
    else if ($('settings').open) $('settings').close();
    else if (!$('card').hidden) select(null);
    else if ($('panel').classList.contains('open')) setPanel(false);
    else native.App.exitApp();
  });
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (ID_PATTERN.test(id) && state.byId.has(id)) select(id, { fly: true });
  });

  let frame = 0, last;
  map.on('mousemove', e => {
    last = e.latlng;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      $('coords').textContent = `X ${Math.round(last.lng)}   Y ${Math.round(last.lat)}`;
    });
  });
}

let updating;

function setUpdateStatus(key, version) {
  $('update-status').textContent = t(key, version);
}

function runUpdate() {
  updating ??= checkUpdate().finally(() => { updating = null; });
}

function wireUpdates() {
  $('updates').hidden = false;
  $('update-check').addEventListener('click', runUpdate);
  native.Updater.addListener('downloading', ({ version }) => setUpdateStatus('updateDownloading', version));
  runUpdate();
}

async function checkUpdate() {
  let update;
  setUpdateStatus('updateChecking');
  try { update = await native.Updater.check(); } catch { return setUpdateStatus('updateCheckFailed'); }
  if (!update?.version) return setUpdateStatus('updateLatest');
  setUpdateStatus('updateReady', update.version);
  if ($('confirm').open) await new Promise(resolve => $('confirm').addEventListener('close', resolve, { once: true }));
  if (!await confirmAsk(t('updateTitle', update.version), t('updateText'), t('updateInstall'))) return;
  try { await native.Updater.install(); } catch { setUpdateStatus('updateFailed'); toast(t('updateFailed')); }
}

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

function addMarker(m) {
  if (state.byId.has(m.id)) return;
  state.all.push(m);
  state.byId.set(m.id, m);
  if (!state.byCat.has(m.category)) state.byCat.set(m.category, []);
  state.byCat.get(m.category).push(m);
  const l = (m.icon ? new IconMarker([m.y, m.x], { renderer, m, icon: m.icon, tint: m.tint, stroke: false, fill: false, ...styleFor(m) }) : new DotMarker([m.y, m.x], { renderer, m, ...styleFor(m) }));
  l.bindTooltip(() => el('span', null, m.name), { direction: 'top', offset: [0, -8], className: 'tip' });
  l.on('click', () => select(m.id));
  state.layers.set(m.id, l);
}

async function start() {
  translatePage();
  $('card-photo').dataset.empty = t('noPhoto');
  wireUi();
  let game, landmarks;
  try {
    [game, landmarks, robbery] = await Promise.all([
      loadJson(`data/gtavimap.${lang}.json`).then(parseGtavimap),
      loadJson('data/landmarks.json').then(raw => parseLandmarks(raw, t('unknownBuilding'))),
      loadJson(`data/robbery.${lang}.json`),
    ]);
  } catch {
    $('status').textContent = t('loadFailed');
    $('status').classList.add('error');
    return;
  }
  await Promise.all([...new Set(game.categories.map(c => c.icon).concat(game.markers.map(m => m.icon)))].map(name => {
    const img = new Image();
    img.src = `media/icons/${name}.png`;
    icons.set(name, img);
    return img.decode().catch(() => {});
  }));

  for (const c of game.categories) state.cats.set(c.id, c);
  for (const c of CATEGORIES) state.cats.set(c.id, { ...c, name: t('cat')[c.id], group: GTADB_GROUP.id, icon: null, collectible: false });
  const groupMeta = new Map([...game.groups, { ...GTADB_GROUP, name: t('gtadbGroup') }].map(g => [g.id, { ...g, cats: [] }]));
  for (const c of state.cats.values()) groupMeta.get(c.group)?.cats.push(c);
  const rank = id => { const i = GROUP_ORDER.indexOf(id); return i < 0 ? GROUP_ORDER.length : i; };
  state.groups = [...groupMeta.values()].filter(g => g.cats.length).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, lang));
  for (const g of state.groups) g.cats.sort((a, b) => a.name.localeCompare(b.name, lang));

  for (const m of game.markers) addMarker(m);
  for (const m of landmarks) addMarker(m);
  buildChecklistUniverse();
  state.enabled = loadEnabled();
  renderSidebar();

  const known = landmarks.filter(l => l.known);
  map.fitBounds(L.latLngBounds(known.map(l => [l.y, l.x])), isMobile() ? { paddingTopLeft: [12, 12], paddingBottomRight: [12, 184] } : { paddingTopLeft: [panelHidden() ? 24 : 396, 24], paddingBottomRight: [24, 24] });
  map.setMaxBounds(map.getBounds().pad(0.8));
  refreshMarkers();
  document.body.classList.add('ready');
  const id = location.hash.slice(1);
  if (ID_PATTERN.test(id) && state.byId.has(id)) select(id, { fly: true });
}

start();
if (native) wireUpdates();
