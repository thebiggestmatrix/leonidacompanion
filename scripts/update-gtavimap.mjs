import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const BASE = 'https://jeanropke.github.io/GTAVIMap/';
const MEDIA = 'https://map-tiles.b-cdn.net/media/gtavi/';
const ROOT = new URL('../', import.meta.url);
const KEY = /^[A-Za-z0-9_.:-]{1,120}$/;
const ICON = /^[a-z0-9_]{1,80}$/;
const SHOT = /^media\/gtavi\/[A-Za-z0-9_.-]{1,120}\.webp$/;

async function get(path, as = 'json') {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(path.startsWith('https://') ? path : BASE + path);
      if (!res.ok) throw new Error(`${res.status} ${path}`);
      return as === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise(r => setTimeout(r, 500 * attempt));
    }
  }
}

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await fn(queue.shift()); }));
}

const finite = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 20000;

const [index, pl, en] = await Promise.all([get('data/datasets.json'), get('locales/pl.json'), get('locales/en.json')]);
const LANGS = { en: [en], pl: [pl, en] };
const sentence = s => (s && s === s.toLocaleUpperCase() && s !== s.toLocaleLowerCase() ? s[0] + s.slice(1).toLocaleLowerCase() : s);
const CHECK_KINDS = new Set(['missions', 'vehicles', 'events', 'challenges']);
const datasets = [];
for (const ds of index.datasets) {
  if (!/^data\/gtavi\/[a-z0-9-]+\.json$/.test(ds.path)) throw new Error(`Unexpected dataset path ${ds.path}`);
  datasets.push([ds.path, await get(ds.path)]);
}
const icons = new Set();
const shots = new Set();

for (const [lang, sources] of Object.entries(LANGS)) {
  const text = key => sources.map(src => src[key]).find(v => typeof v === 'string') ?? null;
  const checklistOf = m => {
    if (!m.checklist) return null;
    let groups;
    try { groups = typeof m.checklist === 'string' ? JSON.parse(m.checklist) : m.checklist; } catch { return null; }
    if (!Array.isArray(groups)) return null;
    const out = [];
    for (const g of groups) {
      if (!g || !KEY.test(g.key) || !CHECK_KINDS.has(g.kind) || !Array.isArray(g.items)) continue;
      const items = [];
      for (const it of g.items) {
        if (!it || !KEY.test(it.key)) continue;
        const entry = { key: it.key, label: text(it.labelI18nKey) ?? (typeof it.label === 'string' ? it.label : '') };
        if (Number.isInteger(it.level) && it.level > 0) entry.level = it.level;
        if (Number.isSafeInteger(it.parTimeMs) && it.parTimeMs > 0) entry.parTimeMs = it.parTimeMs;
        items.push(entry);
      }
      if (items.length) out.push({ key: g.key, kind: g.kind, items });
    }
    return out.length ? out : null;
  };
  const groups = new Map();
  const categories = [];
  const markers = [];

  for (const [path, list] of datasets) {
    for (const c of list) {
      if (!KEY.test(c.key) || !KEY.test(c.group) || !ICON.test(c.icon) || !Array.isArray(c.markers)) throw new Error(`Bad category in ${path}`);
      const ns = c.i18nNamespace ?? 'base';
      if (!groups.has(c.group)) groups.set(c.group, sentence(text(`base.${c.group}.name`)) ?? c.group);
      const catName = text(`${ns}.${c.i18nKey ?? c.key}.name`) ?? c.key.replace(/_/g, ' ');
      const ci = categories.push({ id: c.key, group: c.group, name: catName, icon: c.icon, collectible: c.collectible === true }) - 1;
      icons.add(c.icon);
      for (const m of c.markers) {
        if (m.hidden || !KEY.test(m.key) || !finite(m.x) || !finite(m.y)) continue;
        const own = text(`${ns}.${m.i18nKey ?? m.key}.name`);
        const desc = [m.descriptionI18nKey, m.i18nKey ?? m.key, c.markerDescriptionI18nKey].filter(Boolean).map(k => text(`${ns}.${k}.desc`)).find(Boolean) ?? null;
        const shot = typeof m.screenshot === 'string' && SHOT.test(m.screenshot) ? m.screenshot.slice('media/gtavi/'.length) : null;
        const icon = typeof m.icon === 'string' && ICON.test(m.icon) ? m.icon : null;
        const code = typeof m.doorCode === 'string' && /^[0-9]{1,12}$/.test(m.doorCode) ? m.doorCode : null;
        if (shot) shots.add(shot);
        if (icon) icons.add(icon);
        markers.push([ci, m.key, Math.round(m.x * 10) / 10, Math.round(m.y * 10) / 10, own && own !== catName ? own : null, desc, shot, code, icon, checklistOf(m)]);
      }
    }
  }

  const out = {
    attribution: 'Location data: GTAVIMap by jeanropke (https://jeanropke.github.io/GTAVIMap/). "You may reuse the data collected by GTAVIMap, subject to the rights of the game\'s owners."',
    updated: new Date().toISOString(),
    groups: [...groups].map(([id, name]) => ({ id, name })),
    categories,
    markers,
  };
  await writeFile(new URL(`data/gtavimap.${lang}.json`, ROOT), JSON.stringify(out));
  console.log(`${lang}: groups ${out.groups.length}, categories ${categories.length}, markers ${markers.length}`);
}

await mkdir(new URL('media/icons/', ROOT), { recursive: true });
await mkdir(new URL('media/shots/', ROOT), { recursive: true });
const failed = [];
await pool([...icons], 8, async name => {
  const file = new URL(`media/icons/${name}.png`, ROOT);
  if (existsSync(file)) return;
  try { await writeFile(file, await get(`images/icons/${name}.png`, 'bin')); } catch { failed.push(`icon ${name}`); }
});
await pool([...shots], 8, async name => {
  const file = new URL(`media/shots/${name}`, ROOT);
  if (existsSync(file)) return;
  try { await writeFile(file, await get(MEDIA + name, 'bin')); } catch { failed.push(`shot ${name}`); }
});

console.log(`icons ${icons.size}, shots ${shots.size}, failed ${failed.length}`);
if (failed.length) console.log(failed.slice(0, 20).join('\n'));
