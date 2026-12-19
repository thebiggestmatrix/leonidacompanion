export const TILE_URL = 'tiles/{z}/{z},{y},{x}.jpg';

export const CATEGORIES = [
  { id: 'guns', color: '#ff4d4d', tags: ['#guns'] },
  { id: 'money', color: '#ffd23f', tags: ['#bank', '#loans', '#pawn'] },
  { id: 'gas', color: '#ff8c1a', tags: ['#gas'] },
  { id: 'cars', color: '#c9d1dc', tags: ['#modshop', 'modshop', '#garage', '#paynspray', "#pay'n'spray", '#carwash'] },
  { id: 'food', color: '#ff5fa2', tags: ['#food', 'food', '#fastfood', 'fastfood', '#streetfood', 'restaurant', '#bar', '#beer', '#drinks', '#deli', '#juice', '#ice', '#drivethru', '#nightclub', '#stripclub'] },
  { id: 'shops', color: '#c38bff', tags: ['retail', 'supermarket', '#convenience', '#liquor', '#shoes', 'shoes', '#hair', 'hair', '#electronics', '#casual', 'casual', '#formal', 'formal', '#clothing', 'clothes', '#sportswear', '#souvenirs', '#jewels', '#diamonds', '#tattoos', 'tattoos', '#thrift', '#bargain', '#pharmacy'] },
  { id: 'hotels', color: '#4dd4ff', tags: ['hotel'] },
  { id: 'fun', color: '#d4ff3f', tags: ['landmark', '#landmark', '#landmarks', 'leisure', 'events', '#sculpture', 'sculpture', '#curiosity', '#curiosities', '#ferriswheel', 'point-of-interest', 'sports', 'recreation', '#tennis', '#golf', '#gym', '#racetrack', '#volleyball'] },
  { id: 'transport', color: '#f2f2f2', tags: ['transportation', 'marina', '#bus', '#train', '#metro', '#metromover', '#airport', '#airbase', '#blimp'] },
  { id: 'public', color: '#6ea8ff', tags: ['government', 'public', 'utilities', '#police', 'hospital', '#hospital', '#jail', 'prison', 'church'] },
  { id: 'other', color: '#8a909a', tags: [] },
];

const TAG_TO_CATEGORY = new Map(CATEGORIES.flatMap(c => c.tags.map(t => [t, c.id])));

export function categorize(tags) {
  for (const c of CATEGORIES) if (tags.some(t => TAG_TO_CATEGORY.get(t) === c.id)) return c.id;
  return 'other';
}

export const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/;
const LANDMARK_ID = /^L\d{1,6}$/;
const ICON_NAME = /^[a-z0-9_]{1,80}$/;
const SHOT_NAME = /^[A-Za-z0-9_.-]{1,120}\.webp$/;

export const GTADB_GROUP = { id: 'gtadb' };
export const VEHICLE_GROUP_PREFIX = 'native_vehicle_';
export const GROUP_ORDER = ['exploration', 'collectible_cards', 'waink_locations', 'stunts', 'racing', 'missions', 'illegal_operations', 'robberies', 'goods_dropoffs', 'vehicle_dropoffs', 'random_encounters', 'activities', 'sports', 'points_of_interest', 'locations', 'food_drink', 'style', 'vehicles', 'easter_eggs'];
const DEFAULT_OFF_GROUPS = new Set(['easter_eggs', GTADB_GROUP.id]);

export function isDefaultOn(groupId) {
  return !DEFAULT_OFF_GROUPS.has(groupId) && !groupId.startsWith(VEHICLE_GROUP_PREFIX);
}

export const CARD_GROUP = 'collectible_cards';
export const CARD_COLOR = '#ffc61a';

export const OWN_COLOR_ICONS = new Set(['cocaine_flamingos_blip']);

export const collectibleColor = i => `hsl(${Math.round(i * 137.508) % 360} 90% 60%)`;

const finite = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 20000;
const str = v => (typeof v === 'string' && v ? v : null);
const CHECK_KINDS = new Set(['missions', 'vehicles', 'events', 'challenges']);
const positiveInt = n => Number.isInteger(n) && n > 0 && n < 1e9;

function parseChecklist(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const g of raw) {
    if (!g || !ID_PATTERN.test(g.key) || !CHECK_KINDS.has(g.kind) || !Array.isArray(g.items)) continue;
    const items = [];
    for (const it of g.items) {
      if (!it || !ID_PATTERN.test(it.key)) continue;
      const item = { key: it.key, label: typeof it.label === 'string' ? it.label : '' };
      if (positiveInt(it.level)) item.level = it.level;
      if (positiveInt(it.parTimeMs)) item.parTimeMs = it.parTimeMs;
      items.push(item);
    }
    if (items.length) out.push({ key: g.key, kind: g.kind, items });
  }
  return out.length ? out : null;
}

export function parseGtavimap(raw) {
  if (!raw || !Array.isArray(raw.groups) || !Array.isArray(raw.categories) || !Array.isArray(raw.markers)) throw new Error('Bad GTAVIMap data');
  const groups = raw.groups.filter(g => g && ID_PATTERN.test(g.id)).map(g => ({ id: g.id, name: str(g.name) ?? g.id }));
  const colors = new Map();
  const categories = raw.categories.map(c => {
    if (!c || !ID_PATTERN.test(c.id) || !ID_PATTERN.test(c.group) || !ICON_NAME.test(c.icon)) return null;
    const collectible = c.collectible === true;
    if (collectible && !colors.has(c.id)) {
      const color = c.group === CARD_GROUP ? CARD_COLOR : collectibleColor(colors.size);
      colors.set(c.id, OWN_COLOR_ICONS.has(c.icon) ? null : color);
    }
    return { id: c.id, group: c.group, name: str(c.name) ?? c.id, icon: c.icon, collectible, color: colors.get(c.id) ?? null };
  });
  const markers = [];
  for (const row of raw.markers) {
    if (!Array.isArray(row)) continue;
    const [ci, id, x, y, name, desc, shot, code, icon, rawChecklist] = row;
    const cat = categories[ci];
    if (!cat || !ID_PATTERN.test(id) || !finite(x) || !finite(y)) continue;
    const marker = {
      id, category: cat.id, x, y, known: true, area: '',
      name: str(name) ?? cat.name,
      desc: str(desc),
      shot: typeof shot === 'string' && SHOT_NAME.test(shot) ? shot : null,
      code: typeof code === 'string' && /^[0-9]{1,12}$/.test(code) ? code : null,
      icon: typeof icon === 'string' && ICON_NAME.test(icon) ? icon : cat.icon,
      tint: cat.color,
    };
    const checklist = parseChecklist(rawChecklist);
    if (checklist) marker.checklist = checklist;
    markers.push(marker);
  }
  return { groups, categories: categories.filter(Boolean), markers };
}

export function parseLandmarks(raw, unknownName = 'Unknown building') {
  const out = [];
  for (const [id, row] of Object.entries(raw)) {
    if (!LANDMARK_ID.test(id) || !Array.isArray(row) || !Array.isArray(row[1]) || row[1].length !== 2) continue;
    const [x, y] = row[1].map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const parts = String(row[0] ?? '').split(', ');
    const known = parts[0] && parts[0] !== '?';
    const tags = Array.isArray(row[6]) ? row[6].map(String) : [];
    const rlCoords = Array.isArray(row[4]) && row[4].length === 2 ? row[4].map(Number) : null;
    out.push({
      id,
      name: known ? parts[0] : unknownName,
      known,
      area: parts.slice(1).join(', '),
      x,
      y,
      category: categorize(tags),
      enterable: tags.includes('enterable'),
      igPhoto: Array.isArray(row[2]) && row[2].length === 2,
      rlAddress: row[3] && row[3] !== '?' ? String(row[3]) : '',
      rlCoords: rlCoords && rlCoords.every(Number.isFinite) ? rlCoords : null,
      rlPhoto: Array.isArray(row[5]) && row[5].length === 2,
    });
  }
  return out;
}

const fold = s => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replaceAll('ł', 'l');

const folded = new WeakMap();

export function search(landmarks, query, limit = 50) {
  const q = fold(query.trim());
  if (!q) return [];
  const hits = [];
  for (const l of landmarks) {
    let f = folded.get(l);
    if (!f) folded.set(l, f = [fold(l.name), fold(`${l.area ?? ''} ${l.rlAddress ?? ''} ${l.desc ?? ''}`)]);
    const [name, rest] = f;
    const rank = name.startsWith(q) ? 0 : name.includes(q) ? 1 : rest.includes(q) ? 2 : -1;
    if (rank >= 0 && (l.known || rank === 2)) hits.push([rank, l]);
  }
  hits.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
  return hits.slice(0, limit).map(h => h[1]);
}
