import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { CATEGORIES, categorize, parseLandmarks, parseGtavimap, isDefaultOn, search, CARD_COLOR, CARD_GROUP, ID_PATTERN } from '../data.js';
import { loadVisited, saveVisited, stats, exportProgress, parseImport, STORAGE_KEY, CHECKLIST_KEY, loadChecklist, saveChecklist, MAX_IMPORT_BYTES } from '../progress.js';
import { STRINGS, LANGS, LANG_KEY, pickLang, saveLang } from '../i18n.js';
import { lensMap } from '../glass.js';
import { zoomAt, clampView, MAX_ZOOM } from '../viewer.js';
import { parseSave, mergeSaveProgress, MAX_SAVE_BYTES } from '../save.js';
import { buildSave, inventoryChunk, flagsChunk, scoopChunk, world } from './save-fixture.js';

const raw = JSON.parse(readFileSync(new URL('../data/landmarks.json', import.meta.url), 'utf8'));
const all = parseLandmarks(raw);

function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

test('real dataset keeps every row that has in-game coordinates', () => {
  const placeable = Object.values(raw).filter(r => Array.isArray(r[1]) && r[1].length === 2).length;
  assert.equal(all.length, placeable);
  assert.ok(all.length > 6000);
  assert.ok(all.every(l => Number.isFinite(l.x) && Number.isFinite(l.y)));
  assert.equal(new Set(all.map(l => l.id)).size, all.length);
});

test('known landmark maps to the documented values', () => {
  const l = all.find(x => x.id === 'L25');
  assert.equal(l.name, 'Dominion Hotel');
  assert.equal(l.category, 'hotels');
  assert.deepEqual([l.x, l.y], raw.L25[1]);
  assert.match(l.rlAddress, /Ocean Dr/);
  assert.ok(l.igPhoto && l.rlPhoto);
});

test('categorize: priority, fallbacks and unknown tags', () => {
  assert.equal(categorize(['#guns', 'retail']), 'guns');
  assert.equal(categorize(['retail', 'hotel']), 'shops');
  assert.equal(categorize(['l4', 'enterable']), 'other');
  assert.equal(categorize([]), 'other');
  assert.ok(CATEGORIES.every(c => all.some(l => l.category === c.id)), 'every category has at least one landmark');
});

test('parseLandmarks skips malformed rows instead of throwing', () => {
  const out = parseLandmarks({
    L1: ['?, Somewhere', [1, 2], [], '', [], [], [], 'x', []],
    L2: ['Bad', ['a', 2]],
    L3: ['Bad', [1]],
    '<img src=x>': ['Bad', [1, 2]],
    L4: null,
    L5: [null, [5, 6], null, '?', ['x', 1], null, 'notarray'],
  });
  assert.deepEqual(out.map(l => l.id), ['L1', 'L5']);
  assert.equal(out[0].name, 'Unknown building');
  assert.equal(parseLandmarks({ L1: ['?', [1, 2]] }, 'Nieznany budynek')[0].name, 'Nieznany budynek');
  assert.equal(out[0].known, false);
  assert.equal(out[1].rlAddress, '');
  assert.equal(out[1].rlCoords, null);
});

test('search ranks prefix first, folds diacritics, ignores unnamed by name', () => {
  assert.deepEqual(search(all, '   '), []);
  const hits = search(all, 'dominion');
  assert.equal(hits[0].name, 'Dominion Hotel');
  const sample = [
    { id: 'L1', name: 'Café Łódź', area: 'A', rlAddress: '', known: true },
    { id: 'L2', name: 'Big Cafe', area: 'B', rlAddress: '', known: true },
    { id: 'L3', name: 'Nieznany budynek', area: 'Cafe Street', rlAddress: '', known: false },
  ];
  assert.deepEqual(search(sample, 'cafe').map(l => l.id), ['L1', 'L2', 'L3']);
  assert.deepEqual(search(sample, 'nieznany').map(l => l.id), []);
  assert.equal(search(all, 'a', 5).length, 5);
});

test('loadVisited survives missing, corrupt and hostile storage', () => {
  assert.equal(loadVisited(memoryStorage()).size, 0);
  assert.equal(loadVisited(memoryStorage({ [STORAGE_KEY]: '{broken' })).size, 0);
  assert.equal(loadVisited(memoryStorage({ [STORAGE_KEY]: '{"a":1}' })).size, 0);
  const s = loadVisited(memoryStorage({ [STORAGE_KEY]: JSON.stringify(['L1', 'L1', 5, '<script>', 'L99']) }));
  assert.deepEqual([...s], ['L1', 'L99']);
  assert.equal(loadVisited({ getItem() { throw new Error('denied'); } }).size, 0);
});

test('saveVisited round-trips and reports quota failure', () => {
  const st = memoryStorage();
  assert.equal(saveVisited(st, new Set(['L1', 'L2'])), true);
  assert.deepEqual([...loadVisited(st)], ['L1', 'L2']);
  assert.equal(saveVisited({ setItem() { throw new Error('QuotaExceededError'); } }, new Set(['L1'])), false);
});

test('stats counts per category and ignores unknown ids', () => {
  const per = stats(all, new Set(['L25', 'L999999']), CATEGORIES.map(c => c.id));
  assert.equal(per.get('hotels').done, 1);
  assert.equal([...per.values()].reduce((a, s) => a + s.total, 0), all.length);
  assert.equal([...per.values()].reduce((a, s) => a + s.done, 0), 1);
  const viaFn = stats(all, l => l.id === 'L25', CATEGORIES.map(c => c.id));
  assert.equal(viaFn.get('hotels').done, 1);
  assert.equal([...viaFn.values()].reduce((a, s) => a + s.done, 0), 1);
});

test('checklist storage round-trips, validates keys and reports quota failure', () => {
  const st = memoryStorage();
  assert.equal(loadChecklist(st).size, 0);
  assert.equal(saveChecklist(st, new Set(['stunt_challenge_1', 'robbery:region_1:safes'])), true);
  assert.deepEqual([...loadChecklist(st)].sort(), ['robbery:region_1:safes', 'stunt_challenge_1']);
  assert.deepEqual([...loadChecklist(memoryStorage({ [CHECKLIST_KEY]: JSON.stringify(['ok', '<img>', 5]) }))], ['ok']);
  assert.equal(loadChecklist(memoryStorage({ [CHECKLIST_KEY]: '{broken' })).size, 0);
  assert.equal(saveChecklist({ setItem() { throw new Error('quota'); } }, new Set(['ok'])), false);
});

test('export then import round-trips markers and checklist, v1 backups still load', () => {
  const v = new Set(['L3', 'L1']);
  const c = new Set(['stunt_challenge_2', 'robbery:region_1:kk1']);
  const text = exportProgress(v, c, new Date('2026-12-15T00:00:00Z'));
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 2);
  assert.deepEqual(parsed.visited, ['L1', 'L3']);
  assert.deepEqual(parsed.checklist, ['robbery:region_1:kk1', 'stunt_challenge_2']);
  const back = parseImport(text);
  assert.deepEqual([...back.visited].sort(), ['L1', 'L3']);
  assert.deepEqual([...back.checklist].sort(), ['robbery:region_1:kk1', 'stunt_challenge_2']);
  const empty = parseImport(exportProgress(new Set(), new Set()));
  assert.equal(empty.visited.size, 0);
  assert.equal(empty.checklist.size, 0);
  const v1 = parseImport(JSON.stringify({ app: 'gtacompanion', version: 1, visited: ['L2'] }));
  assert.deepEqual([...v1.visited], ['L2']);
  assert.equal(v1.checklist.size, 0);
});

test('parseImport rejects bad files with a readable reason', () => {
  const cases = [
    ['not json', /^Error: not-json$/],
    ['null', /^Error: not-progress$/],
    ['[]', /^Error: not-progress$/],
    ['{"app":"other","version":1,"visited":[]}', /^Error: not-progress$/],
    ['{"app":"gtacompanion","version":2,"visited":[]}', /^Error: not-progress$/],
    ['{"app":"gtacompanion","version":1,"visited":"L1"}', /^Error: not-progress$/],
    ['{"app":"gtacompanion","version":1,"visited":["L1","<img onerror=alert(1)>"]}', /^Error: bad-entries$/],
    ['{"app":"gtacompanion","version":1,"visited":[{"__proto__":1}]}', /^Error: bad-entries$/],
    ['{"app":"gtacompanion","version":2,"visited":[],"checklist":"x"}', /^Error: not-progress$/],
    ['{"app":"gtacompanion","version":2,"visited":[],"checklist":["ok","<img onerror=alert(1)>"]}', /^Error: bad-entries$/],
    ['{"app":"gtacompanion","version":2,"visited":[],"checklist":[{"__proto__":1}]}', /^Error: bad-entries$/],
    ['{"app":"gtacompanion","version":3,"visited":[],"checklist":[]}', /^Error: not-progress$/],
    ['x'.repeat(MAX_IMPORT_BYTES + 1), /^Error: too-big$/],
  ];
  for (const [input, msg] of cases) assert.throws(() => parseImport(input), msg, input.slice(0, 60));
  assert.throws(() => parseImport(undefined), /^Error: too-big$/);
  for (const code of ['too-big', 'not-json', 'not-progress', 'bad-entries']) for (const l of Object.keys(LANGS)) assert.ok(STRINGS[l][`import.${code}`], `${l} ${code}`);
});

const gameRaw = JSON.parse(readFileSync(new URL('../data/gtavimap.pl.json', import.meta.url), 'utf8'));
const game = parseGtavimap(gameRaw);

test('GTAVIMap data: every row parses, ids are unique across both sources, every icon and screenshot exists', () => {
  assert.equal(game.markers.length, gameRaw.markers.length);
  assert.equal(game.categories.length, gameRaw.categories.length);
  assert.ok(game.markers.length > 15000);
  const ids = new Set([...game.markers.map(m => m.id), ...all.map(l => l.id)]);
  assert.equal(ids.size, game.markers.length + all.length);
  const groups = new Set(game.groups.map(g => g.id));
  for (const c of game.categories) assert.ok(groups.has(c.group), c.id);
  for (const icon of new Set(game.markers.map(m => m.icon))) assert.ok(existsSync(new URL(`../media/icons/${icon}.png`, import.meta.url)), icon);
  const shots = game.markers.filter(m => m.shot);
  assert.ok(shots.length > 900);
  for (const m of shots) assert.ok(existsSync(new URL(`../media/shots/${m.shot}`, import.meta.url)), m.shot);
  const card = game.markers.find(m => m.id === 'card_jack_of_hearts_lexi_campbell_gold');
  assert.equal(card.name, 'Lexi Campbell - Złoty');
  assert.equal(card.category, 'native_cards_jack_of_hearts');
  assert.equal(game.markers.find(m => m.id === 'door_scrumpys_orchard_garage').code, '360782');
});

const saveIndex = JSON.parse(readFileSync(new URL('../data/gtavi-save-index.json', import.meta.url), 'utf8'));
const emptyIndex = {
  inventory: {}, sets: {}, stunts: {}, drones: {}, inventoryTotals: {}, robberies: {},
  operations: {}, valuables: {}, wymanCars: {}, scoopContainers: {}, hoops: {},
  meditations: {}, racingTrials: {}, rangeLevels: {}, poolTables: {}, raceSeries: {},
  robberyTargets: {}, stickUps: {}, smashNGrabs: {},
};

test('marker checklists are extracted, localized and identical across languages', () => {
  const en = parseGtavimap(JSON.parse(readFileSync(new URL('../data/gtavimap.en.json', import.meta.url), 'utf8')));
  const stunt = game.markers.find(m => m.id === 'native_stuntjump_f989b000_171766542');
  assert.equal(stunt.checklist[0].kind, 'challenges');
  assert.ok(stunt.checklist[0].items[0].label);
  assert.equal(en.markers.find(m => m.id === 'native_stuntjump_f989b000_171766542').checklist[0].items[0].label, 'Land the jump over a train');
  const drone = game.markers.find(m => m.id === 'top_fun_draper_island');
  assert.deepEqual(drone.checklist.map(g => g.kind).sort(), ['challenges', 'missions']);
  assert.ok(drone.checklist.find(g => g.kind === 'challenges').items[0].parTimeMs > 0);
  assert.equal(drone.checklist.find(g => g.kind === 'missions').items[0].level, 1);
  const range = game.markers.find(m => m.category === 'native_region_shooting_ranges' && m.checklist);
  assert.equal(range.checklist[0].kind, 'events');
  assert.equal(range.checklist[0].items.length, 4);
  const wyman = game.markers.find(m => m.id === 'wyman_scrapyard');
  assert.equal(wyman.checklist[0].kind, 'vehicles');
  const venue = game.markers.find(m => m.id.startsWith('race_meet_') && m.checklist);
  assert.equal(venue.checklist[0].kind, 'missions');
  const shape = g => g.markers.filter(m => m.checklist).map(m => [m.id, m.checklist.map(gr => [gr.key, gr.kind, gr.items.map(it => [it.key, it.level ?? null, it.parTimeMs ?? null])])]);
  assert.deepEqual(shape(en), shape(game));
  assert.ok(game.markers.filter(m => !m.checklist).every(m => !Object.hasOwn(m, 'checklist')));
});

test('robbery metadata is localized and covers checklist key shapes', () => {
  const en = JSON.parse(readFileSync(new URL('../data/robbery.en.json', import.meta.url), 'utf8'));
  const pl = JSON.parse(readFileSync(new URL('../data/robbery.pl.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(en.regions).length, 430);
  assert.deepEqual(Object.keys(en.regions), Object.keys(pl.regions));
  assert.match(en.source, /GTAVIMap/);
  assert.equal(en.labels.cashRegisters, 'Cash register');
  assert.equal(pl.labels.cashRegisters, 'Kasa');
  assert.equal(en.regions.native_big_bank_4e0ef11d.security, undefined);
  assert.equal(en.regions.native_criminal_compound_c51852ed.valuables[0].label, 'Office safe');
  assert.equal(pl.regions.native_criminal_compound_c51852ed.valuables[0].label.length > 0, true);
  for (const [region, info] of Object.entries(en.regions)) {
    for (const target of ['cashRegisters', 'cashDrawers', 'safes', 'vaults', 'depositBoxes']) {
      if (info[target] > 0) assert.match(`robbery:${region}:${target}`, ID_PATTERN);
    }
    for (const v of info.valuables ?? []) {
      assert.ok(v.label && v.id);
      assert.match(v.safe ? `robbery:${region}:safes` : `robbery:${region}:${v.id}`, ID_PATTERN);
    }
  }
});

test('checklist universe covers every parser checklist key from the index', () => {
  const markerKeys = new Set();
  for (const m of game.markers) for (const g of m.checklist ?? []) for (const it of g.items) markerKeys.add(it.key);
  const rob = JSON.parse(readFileSync(new URL('../data/robbery.pl.json', import.meta.url), 'utf8'));
  const byId = new Map(game.markers.map(m => [m.id, m]));
  const metaKeys = new Set();
  for (const [region, info] of Object.entries(rob.regions)) {
    const marker = byId.get(region);
    if (!marker) continue;
    const safeVals = (info.valuables ?? []).filter(v => v.safe);
    const bank = marker.category === 'native_region_banks' || marker.category === 'big_banks';
    for (const target of ['cashRegisters', 'cashDrawers', 'safes', 'vaults', 'depositBoxes']) {
      if (!(info[target] > 0)) continue;
      if (target === 'safes' && safeVals.length) continue;
      if (target === 'depositBoxes' && bank) continue;
      metaKeys.add(`robbery:${region}:${target}`);
    }
    for (const v of info.valuables ?? []) metaKeys.add(v.safe && safeVals.length === 1 ? `robbery:${region}:safes` : `robbery:${region}:${v.id}`);
  }
  const all = key => markerKeys.has(key) || metaKeys.has(key);
  for (const key of Object.keys(saveIndex.rangeLevels)) assert.ok(all(key), key);
  for (const key of Object.keys(saveIndex.wymanCars)) assert.ok(all(key), key);
  for (const list of Object.values(saveIndex.stunts)) for (const [, check] of Object.values(list)) if (check) assert.ok(all(check), check);
  for (const list of Object.values(saveIndex.drones)) for (const [, , key, check] of list) { assert.ok(all(key), key); assert.ok(all(check), check); }
  for (const s of Object.values(saveIndex.raceSeries)) for (const key of s.checklistKeys) assert.ok(all(key), key);
  for (const [region, info] of Object.entries(saveIndex.valuables)) for (const key of info.keys ?? []) assert.ok(all(`robbery:${region}:${key}`), `${region}:${key}`);
  for (const [region, targets] of Object.entries(saveIndex.robberyTargets)) for (const target of targets) assert.ok(all(`robbery:${region}:${target}`), `${region}:${target}`);
});

test('save index has all GTAVIMap mapping tables and marker keys exist in app data', () => {
  const expected = {
    inventory: 36, sets: 1, stunts: 4, drones: 14, inventoryTotals: 1, robberies: 10,
    operations: 9, valuables: 39, wymanCars: 5, scoopContainers: 47, hoops: 100,
    meditations: 9, racingTrials: 13, rangeLevels: 42, poolTables: 17, raceSeries: 6,
    robberyTargets: 155, stickUps: 3, smashNGrabs: 2,
  };
  for (const [key, count] of Object.entries(expected)) {
    assert.equal(typeof saveIndex[key], 'object', key);
    assert.equal(Object.keys(saveIndex[key]).length, count, key);
  }
  const markers = new Set(gameRaw.markers.map(m => m[1]));
  for (const list of Object.values(saveIndex.inventory)) for (const key of Object.keys(list)) assert.ok(markers.has(key), key);
  assert.match(saveIndex.source, /GTAVIMap/);
});

test('parseSave marks inventory collectibles from both inventory tables', () => {
  const [a, b] = Object.entries(saveIndex.inventory.native_cards_jack_of_hearts);
  const out = parseSave(buildSave({
    $0xe4fcc5fa: inventoryChunk([[a[1], true]], [[a[1], false], [b[1], true]]),
  }), saveIndex);
  assert.equal(MAX_SAVE_BYTES, 33554432);
  assert.equal(out.markers.get(a[0]), true);
  assert.equal(out.markers.get(b[0]), true);
  assert.equal(out.markers.has('card_jack_of_hearts_kadisha_pink'), false);
});

test('parseSave reads world state for collectibles, challenges, robberies, operations and sets', () => {
  const [hoopKey, hoopHash] = Object.entries(saveIndex.hoops)[0];
  const [poolKey, poolHash] = Object.entries(saveIndex.poolTables)[0];
  const [trialKey, trialHash] = Object.entries(saveIndex.racingTrials)[0];
  const [medKey, medHashes] = Object.entries(saveIndex.meditations)[0];
  const [stuntCat, stuntList] = Object.entries(saveIndex.stunts)[0];
  const [stuntKey, [stuntHash, stuntCheck]] = Object.entries(stuntList)[0];
  const droneMulti = Object.entries(saveIndex.drones).find(([, list]) => list.length > 1);
  const [opCat, opList] = Object.entries(saveIndex.operations).find(([, list]) => Object.keys(list).length);
  const [opKey, opHash] = Object.entries(opList)[0];
  const [robCat, robList] = Object.entries(saveIndex.robberies)[0];
  const [robKey, robHash] = Object.entries(robList)[0];
  const [setCat, setList] = Object.entries(saveIndex.sets)[0];
  const [setKey, setHashes] = Object.entries(setList)[0];
  const worldChunk = world({
    char: {
      2439299055: {
        [`5b5eeffe/${stuntHash}`]: 3,
        [`${droneMulti[1][0][0]}/${droneMulti[1][0][1]}`]: 3,
      },
      2293736063: { [`5b5eeffe/${trialHash}`]: 1 },
      3766345154: { '5b5eeffe/00000000': 3 },
    },
    bool: {
      1106332968: { [`5b5eeffe/${hoopHash}`]: true },
      4240986932: { [`5b5eeffe/${poolHash}`]: false },
      2806771261: Object.fromEntries(medHashes.map(h => [`5b5eeffe/${h}`, true])),
    },
    int: {
      1019739057: { [`5b5eeffe/${robHash}`]: 1 },
    },
    ops: {
      1591280980: { [`${opHash}/00000000`]: 1 },
      1994915241: { [`${opHash}/00000000`]: 0 },
    },
  });
  const out = parseSave(buildSave({
    $0xe4fcc5fa: inventoryChunk(setHashes.map(h => [h, true])),
    $0x0635cbd9: worldChunk,
  }), saveIndex);
  assert.equal(out.markers.get(hoopKey), true);
  assert.equal(out.markers.get(poolKey), false);
  assert.equal(out.markers.get(trialKey), true);
  assert.equal(out.markers.get(medKey), true);
  assert.equal(out.markers.get(stuntKey), true);
  assert.equal(out.markers.has(droneMulti[1][0][2]), false);
  assert.equal(out.markers.get(opKey), true);
  assert.equal(out.markers.get(robKey), true);
  assert.equal(out.markers.get(setKey), true);
  assert.equal(out.checklist.get(stuntCheck), true);
  assert.equal(out.checklist.get(droneMulti[1][0][2]), true);
  assert.equal(out.checklist.get(droneMulti[1][0][3]), true);
  assert.ok(stuntCat && opCat && robCat && setCat);
});

test('parseSave handles single drones, race series markers and stick-ups', () => {
  const custom = {
    ...emptyIndex,
    drones: { top_single: [['0a0b0c0d', '1e1f2021', 'drone_check', 'drone_par']] },
    raceSeries: { series: { id: '12345678', total: 2, markerKeys: ['series_marker'], checklistKeys: [] } },
    robberies: { region: { rob_region: 'aaaaaaaa' } },
    stickUps: { deadbeef: { rob_region: 'bbbbbbbb' } },
  };
  const out = parseSave(buildSave({
    $0x0635cbd9: world({
      char: { 2439299055: { '0a0b0c0d/1e1f2021': 1 } },
      int: {
        3607868412: { '5b5eeffe/12345678': 2 },
        1019739057: { '5b5eeffe/bbbbbbbb': 1 },
        2233506915: { '5b5eeffe/deadbeef': 1 },
      },
    }),
  }), custom);
  assert.equal(out.markers.get('top_single'), true);
  assert.equal(out.markers.get('series_marker'), true);
  assert.equal(out.markers.get('rob_region'), true);
});

test('parseSave collects checklist progress from every source', () => {
  const custom = {
    ...emptyIndex,
    rangeLevels: { range_beginner: '5b5eeffe/aaaaaaaa', range_master: '5b5eeffe/bbbbbbbb' },
    wymanCars: { wyman_reward_deviant: '12345678', wyman_reward_riata: '87654321' },
    stunts: { native_stunt_jumps: { stunt_marker: ['cccccccc', 'stunt_challenge_1'] } },
    drones: { top_fun_test: [['11111111', '22222222', 'race_1', 'par_1'], ['11111111', '33333333', 'race_2', 'par_2']] },
    raceSeries: { series: { id: '44444444', total: 2, markerKeys: ['series_marker'], checklistKeys: ['series_check_1', 'series_check_2'] } },
    operations: { op: { op_region: '55555555' } },
    valuables: { op_region: { total: 2, keys: ['kk1', 'kk2'], splitSafes: true } },
    robberies: { shop: { shop_region: '66666666' } },
    robberyTargets: { shop_region: ['cashRegisters', 'safes'] },
  };
  const out = parseSave(buildSave({
    $0xe4fcc5fa: inventoryChunk([['12345678', true], ['87654321', false]]),
    $0x0635cbd9: world({
      char: {
        2439299055: {
          '5b5eeffe/cccccccc': 3,
          '11111111/22222222': 3,
          '11111111/33333333': 1,
        },
        2293736063: {
          '5b5eeffe/aaaaaaaa': 1,
          '5b5eeffe/bbbbbbbb': 0,
        },
      },
      int: {
        3607868412: { '5b5eeffe/44444444': 2 },
        1019739057: { '5b5eeffe/66666666': 1 },
      },
      ops: {
        1591280980: { '55555555/00000000': 1 },
        1994915241: { '55555555/00000000': 2 },
      },
    }),
    $0x940e954d: flagsChunk([['66666666', 524288 | 512 | 1024]]),
  }), custom);
  assert.equal(out.checklist.get('range_beginner'), true);
  assert.equal(out.checklist.get('range_master'), false);
  assert.equal(out.checklist.get('wyman_reward_deviant'), true);
  assert.equal(out.checklist.get('wyman_reward_riata'), false);
  assert.equal(out.markers.get('stunt_marker'), true);
  assert.equal(out.checklist.get('stunt_challenge_1'), true);
  assert.equal(out.checklist.get('race_1'), true);
  assert.equal(out.checklist.get('par_1'), true);
  assert.equal(out.checklist.get('race_2'), true);
  assert.equal(out.checklist.get('par_2'), false);
  assert.equal(out.markers.has('top_fun_test'), false);
  assert.equal(out.markers.get('series_marker'), true);
  assert.equal(out.checklist.get('series_check_1'), true);
  assert.equal(out.checklist.get('series_check_2'), true);
  assert.equal(out.markers.get('op_region'), true);
  assert.equal(out.checklist.get('robbery:op_region:kk1'), true);
  assert.equal(out.checklist.get('robbery:op_region:kk2'), true);
  assert.equal(out.checklist.get('robbery:op_region:safes'), false);
  assert.equal(out.markers.get('shop_region'), true);
  assert.equal(out.checklist.get('robbery:shop_region:cashRegisters'), true);
  assert.equal(out.checklist.get('robbery:shop_region:safes'), true);
  assert.equal(out.checklist.has('robbery:shop_region:vaults'), false);
  assert.deepEqual(out.counts.get('native_region_shooting_ranges'), { done: 1, total: 2 });
  assert.deepEqual(out.counts.get('native_wyman_cars'), { done: 1, total: 2 });
  assert.deepEqual(out.counts.get('stunt_challenges'), { done: 1, total: 1 });
  assert.deepEqual(out.counts.get('top_fun_drones'), { done: 2, total: 2 });
  assert.deepEqual(out.counts.get('drone_challenges'), { done: 1, total: 2 });
  assert.deepEqual(out.counts.get('robbery_loot_cashRegisters'), { done: 1, total: 1 });
  assert.deepEqual(out.counts.get('robbery_loot_safes'), { done: 1, total: 1 });
  assert.deepEqual(out.counts.get('operation_valuables'), { done: 2, total: 2 });
  assert.deepEqual(out.counts.get('series'), { done: 2, total: 2, linked: 3 });
});

test('parseSave reads robbery flags and scoop containers', () => {
  const [, robList] = Object.entries(saveIndex.robberies)[0];
  const [robA, robB, robC] = Object.entries(robList);
  const scoopEntries = Object.entries(saveIndex.scoopContainers);
  const doors = scoopEntries.find(([, v]) => v[1] === 'doors');
  const lid = scoopEntries.find(([, v]) => v[1] === 'lid');
  const out = parseSave(buildSave({
    $0x940e954d: flagsChunk([[robA[1], 524288 | 512 | 1024 | 2048]]),
    $0x5399d3f4: scoopChunk([
      { hash: doors[0], type: 'doors', open: true },
      { hash: lid[0], type: 'lid', open: true },
      { hash: scoopEntries.find(([, v]) => v[1] === 'doors' && v[0] !== doors[1][0])?.[0] ?? doors[0], type: 'doors', open: false },
    ]),
  }), saveIndex);
  assert.equal(out.markers.get(robA[0]), true, 'looted flag marks robbery');
  for (const target of saveIndex.robberyTargets[robA[0]] ?? []) assert.equal(out.checklist.get(`robbery:${robA[0]}:${target}`), true, target);
  assert.equal(out.markers.has(robB[0]), false, 'robbery without count or loot flag stays absent');
  assert.equal(out.markers.has(robC?.[0]), false, 'unknown entries stay absent');
  assert.equal(out.markers.get(doors[1][0]), true);
  assert.equal(out.markers.get(lid[1][0]), true);
});

test('parseSave rejects malformed and hostile saves with not-save', () => {
  const valid = buildSave({ $0xe4fcc5fa: {} });
  const wrongVersion = new Uint8Array(valid);
  wrongVersion[4] = 2;
  const wrongMagic = new Uint8Array(valid);
  wrongMagic[0] = 0;
  const badTyped = buildSave({ $0xe4fcc5fa: {
    $0xbc515b02: {
      $0x2c99b768: { $content: 'int_array', $data: ['x'] },
      $0xcab27d5f: { $content: 'char_array', $data: [1] },
    },
  } });
  const badLengths = buildSave({ $0xe4fcc5fa: {
    $0xbc515b02: {
      $0x2c99b768: { $content: 'int_array', $data: [1, 2] },
      $0xcab27d5f: { $content: 'char_array', $data: [1] },
    },
  } });
  const twoChunks = buildSave({ $0xe4fcc5fa: {}, $0x0635cbd9: {} });
  const overlapping = new Uint8Array(twoChunks);
  new DataView(overlapping.buffer).setUint32(16 + 20 + 12, new DataView(twoChunks.buffer).getUint32(16 + 12, true), true);
  const dupScoped = world({ bool: { 1106332968: { [`5b5eeffe/${Object.values(saveIndex.hoops)[0]}`]: true } } });
  const dupField = dupScoped.$0x77096582;
  for (const key of ['$0x92f37a48', '$0x4d20ff5b', '$0x46be9d78']) dupField[key].$data.push(dupField[key].$data[0]);
  dupField.$0x450ce2f0.push(dupField.$0x450ce2f0[0]);
  const scoopHash = Object.keys(saveIndex.scoopContainers)[0];
  const heavyScoop = {
    $0xf4d28191: Array.from({ length: 1001 }, () => ({ $0xc70b07dd: 0, $0xe3c18ce6: 0 })),
    $0xed72c8f1: [{ $0x7efea5a0: { $data: '0x' + scoopHash } }],
    $0x96fbfaaf: Array.from({ length: 1000 }, (_, i) => ({
      $0xc79e0379: i === 999 ? 65535 : i + 1,
      $0x410c5e08: { $data: '0x442eaf97' },
      $0x38a05778: 1,
    })),
  };
  const cases = [
    new Uint8Array(0),
    new Uint8Array(15),
    new Uint8Array(valid).fill(0),
    wrongVersion,
    wrongMagic,
    valid.subarray(0, valid.length - 1),
    new Uint8Array(MAX_SAVE_BYTES + 1),
    badTyped,
    badLengths,
    buildSave({ $0xe4fcc5fa: 'not json' }),
    buildSave({ $0xe4fcc5fa: new Uint8Array([0xff, 0xfe]) }),
    buildSave({ $0x5399d3f4: scoopChunk([{ hash: scoopHash, type: 'doors', open: true, loop: true }]) }),
    buildSave({ $0x5399d3f4: heavyScoop }),
    buildSave({ '$0xe4fcc5fa': {}, e4fcc5fa: {} }),
    overlapping,
    buildSave({ $0x0635cbd9: dupScoped }),
    buildSave({ $0x940e954d: flagsChunk([[Object.values(saveIndex.robberies)[0] && Object.values(Object.values(saveIndex.robberies)[0])[0], 524288], [Object.values(Object.values(saveIndex.robberies)[0])[0], 524288]]) }),
  ];
  for (const bad of cases) assert.throws(() => parseSave(bad, saveIndex), /^Error: not-save$/);
  const proto = parseSave(buildSave({ $0xe4fcc5fa: '{"$0x7a47cb05":{"$0xe4fcc5fa":{"__proto__":{"polluted":true}}}}' }), saveIndex);
  assert.equal(proto.markers.size, 0);
  assert.equal(proto.checklist.size, 0);
  assert.equal({}.polluted, undefined);
  assert.equal(parseSave(valid, saveIndex).markers.size, 0);
});

test('mergeSaveProgress adds true, removes false only for parsed markers', () => {
  const visited = new Set(['card_a', 'readable_x', 'L25', 'native_unknown']);
  const markers = new Map([['card_a', false], ['card_b', true], ['readable_x', true]]);
  const res = mergeSaveProgress(visited, markers);
  assert.deepEqual([...res.next].sort(), ['L25', 'card_b', 'native_unknown', 'readable_x']);
  assert.equal(res.added, 1);
  assert.equal(res.removed, 1);
  assert.equal(visited.has('card_a'), true);
  const same = mergeSaveProgress(res.next, new Map([['card_b', true]]));
  assert.equal(same.added, 0);
  assert.equal(same.removed, 0);
  assert.notEqual(same.next, res.next);
});

test('parseGtavimap rejects broken shapes and skips hostile rows', () => {
  for (const bad of [null, {}, { groups: [], categories: [] }, { groups: 1, categories: [], markers: [] }]) assert.throws(() => parseGtavimap(bad));
  const out = parseGtavimap({
    groups: [{ id: 'g', name: 'Grupa' }, { id: '<script>', name: 'x' }],
    categories: [
      { id: 'c', group: 'g', name: 'Kat', icon: 'ok_icon', collectible: true },
      { id: 'evil', group: 'g', name: 'x', icon: '../../etc/passwd' },
      null,
    ],
    markers: [
      [0, 'a', 1, 2, 'Nazwa', 'Opis', 'shot.webp', '1234', 'other_icon'],
      [0, 'b', 3, 4, null, null, '../x.webp', '12ab', '../bad'],
      [1, 'c', 1, 1],
      [2, 'd', 1, 1],
      [9, 'e', 1, 1],
      [0, '<img>', 1, 1],
      [0, 'f', NaN, 1],
      [0, 'g', 1e9, 1],
      [0, 'h', '1', 1],
      'junk',
    ],
  });
  assert.deepEqual(out.groups.map(g => g.id), ['g']);
  assert.deepEqual(out.categories.map(c => c.id), ['c']);
  assert.deepEqual(out.markers.map(m => m.id), ['a', 'b']);
  assert.deepEqual(out.markers[0], { id: 'a', category: 'c', x: 1, y: 2, known: true, area: '', name: 'Nazwa', desc: 'Opis', shot: 'shot.webp', code: '1234', icon: 'other_icon', tint: 'hsl(0 90% 60%)' });
  assert.equal(out.markers[1].name, 'Kat', 'unnamed marker falls back to its category');
  assert.equal(out.markers[1].shot, null);
  assert.equal(out.markers[1].code, null);
  assert.equal(out.markers[1].icon, 'ok_icon');
});

test('default layers: gameplay on, vehicle spawns, easter eggs and gtadb buildings off', () => {
  assert.equal(isDefaultOn('exploration'), true);
  assert.equal(isDefaultOn('collectible_cards'), true);
  assert.equal(isDefaultOn('native_vehicle_boats'), false);
  assert.equal(isDefaultOn('easter_eggs'), false);
  assert.equal(isDefaultOn('gtadb'), false);
});

test('search finds collectibles by name and description, with diacritics folded', () => {
  assert.equal(search(game.markers, 'lexi campbell - zloty')[0].id, 'card_jack_of_hearts_lexi_campbell_gold');
  assert.equal(search(game.markers, 'scrumpy')[0].id, 'door_scrumpys_orchard_garage');
  assert.ok(search(game.markers, 'declasse applesauce').some(m => m.id === 'door_scrumpys_orchard_garage'), 'description match');
});

test('collectibles get a distinct color per category, every card is gold, other blips stay white', () => {
  const collectible = new Map(game.categories.filter(c => c.collectible).map(c => [c.id, c]));
  const nonCard = [...collectible.values()].filter(c => c.group !== CARD_GROUP && c.color);
  assert.ok(nonCard.length > 40);
  const flamingos = collectible.get('native_cocaine_flamingos');
  assert.equal(flamingos.color, null, 'flamingos keep their own pink blip');
  assert.ok(game.markers.filter(m => m.category === flamingos.id).every(m => m.tint === null));
  assert.equal(collectible.get('native_doubloons').color, 'hsl(330 90% 60%)', 'other collectibles get stable distinct colors');
  assert.equal(new Set(nonCard.map(c => c.color)).size, nonCard.length, 'every collectible type has its own color');
  for (const c of game.categories.filter(c => !c.collectible)) assert.equal(c.color, null, c.id);
  const cards = game.markers.filter(m => collectible.get(m.category)?.group === CARD_GROUP);
  assert.ok(cards.length > 450);
  for (const m of cards) assert.equal(m.tint, CARD_COLOR, m.id);
  assert.ok(!nonCard.some(c => c.color === CARD_COLOR), 'gold is reserved for cards');
  assert.equal(game.markers.find(m => m.id === 'door_scrumpys_orchard_garage').tint, null);
});

test('English and Polish data files describe the same markers, translated', () => {
  const en = parseGtavimap(JSON.parse(readFileSync(new URL('../data/gtavimap.en.json', import.meta.url), 'utf8')));
  assert.deepEqual(en.markers.map(m => [m.id, m.category, m.x, m.y, m.icon, m.shot, m.code, m.tint]), game.markers.map(m => [m.id, m.category, m.x, m.y, m.icon, m.shot, m.code, m.tint]));
  assert.deepEqual(en.categories.map(c => [c.id, c.color]), game.categories.map(c => [c.id, c.color]));
  assert.equal(en.markers.find(m => m.id === 'card_jack_of_hearts_lexi_campbell_gold').name, 'Lexi Campbell - Gold');
  assert.equal(en.groups.find(g => g.id === 'locations').name, 'Locations');
  assert.equal(game.groups.find(g => g.id === 'locations').name, 'Miejsca', 'all-caps group names are sentence-cased');
  assert.ok(en.groups.every(g => g.name !== g.name.toUpperCase()), 'no shouting group names');
});

test('language: English by default, only known languages are accepted', () => {
  const st = (v, fail) => ({ getItem: k => { if (fail) throw new Error('denied'); return k === LANG_KEY ? v : null; }, setItem: (k, x) => { if (fail) throw new Error('quota'); st.saved = [k, x]; } });
  assert.equal(pickLang(st(null)), 'en');
  assert.equal(pickLang(st('pl')), 'pl');
  for (const bad of ['de', '', '__proto__', 'constructor', 'toString', 'PL', '<script>']) assert.equal(pickLang(st(bad)), 'en', bad);
  assert.equal(pickLang(st('pl', true)), 'en');
  const ok = st(null);
  assert.equal(saveLang(ok, 'pl'), true);
  assert.equal(saveLang(ok, '__proto__'), false);
  assert.equal(saveLang(st(null, true), 'pl'), false);
});

test('translations: both languages define every key with the same kind of value and no em dashes', () => {
  const walk = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? walk(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const [en, pl] = [walk(STRINGS.en), walk(STRINGS.pl)];
  assert.deepEqual(en.map(([k, v]) => [k, typeof v]), pl.map(([k, v]) => [k, typeof v]));
  for (const [k, v] of [...en, ...pl]) {
    const text = typeof v === 'function' ? v('X', 'Y') : v;
    assert.ok(typeof text === 'string' && text.length, k);
    assert.ok(!/[\u2014\u2013]/.test(text), `${k} has a long dash`);
  }
  assert.deepEqual(Object.keys(STRINGS.en.cat).sort(), CATEGORIES.map(c => c.id).sort());
  assert.equal(STRINGS.en.places(1), '1 place');
  assert.equal(STRINGS.en.places(1200), '1,200 places');
  assert.deepEqual([1, 2, 5, 12, 22, 25].map(STRINGS.pl.places), ['1 miejsce', '2 miejsca', '5 miejsc', '12 miejsc', '22 miejsca', '25 miejsc']);
});

test('lens map: neutral inside, bends edges inward, symmetric, stays in range', () => {
  const w = 120, h = 80, px = (d, x, y) => [d[(y * w + x) * 4], d[(y * w + x) * 4 + 1], d[(y * w + x) * 4 + 3]];
  const d = lensMap(w, h, 20, 24, 24);
  assert.equal(d.length, w * h * 4);
  assert.deepEqual(px(d, 60, 40), [128, 128, 255], 'centre is untouched');
  assert.deepEqual(px(d, 60, 30), [128, 128, 255], 'deeper than the band is untouched');
  const [lx] = px(d, 0, 40), [rx] = px(d, w - 1, 40);
  assert.ok(lx > 200 && rx < 56, `left edge samples rightwards, right edge leftwards: ${lx} ${rx}`);
  assert.ok(Math.abs((lx - 128) + (rx - 128)) <= 2, 'left and right edges mirror');
  const [, ty] = px(d, 60, 0), [, by] = px(d, 60, h - 1);
  assert.ok(ty > 200 && by < 56, `top samples down, bottom samples up: ${ty} ${by}`);
  const [ax] = px(d, 4, 40), [bx] = px(d, 14, 40);
  assert.ok(ax > bx && bx >= 128, 'bending fades towards the inside of the band');
  for (let i = 0; i < d.length; i += 4) assert.ok(d[i + 2] === 128 && d[i + 3] === 255);
  for (const [W, H, r, b] of [[1, 1, 0, 24], [40, 40, 999, 24], [300, 10, 5, 60], [10, 300, 0, 0]]) {
    const m = lensMap(W, H, r, b, 24);
    assert.equal(m.length, W * H * 4, `${W}x${H}`);
    assert.ok(m.every(v => v >= 0 && v <= 255));
  }
  assert.ok(lensMap(10, 300, 0, 0, 24).every((v, i) => i % 4 === 3 ? v === 255 : v === 128), 'zero band leaves the map neutral');
});

test('photo viewer maths: zoom keeps the point under the finger, clamp keeps the photo on screen', () => {
  const screen = (v, u) => v.x + v.s * u;
  for (const [v, s, p] of [[{ s: 1, x: 0, y: 0 }, 2.5, 120], [{ s: 2, x: -40, y: 10 }, 4, -300], [{ s: 3, x: 90, y: 0 }, 1, 0]]) {
    const n = zoomAt(v, s, p, p);
    const u = (p - v.x) / v.s;
    assert.ok(Math.abs(screen(n, u) - p) < 1e-9, 'anchor point does not move');
    assert.equal(n.s, s);
  }
  const small = clampView({ s: 0.5, x: 50, y: -50 }, 390, 219, 390, 844);
  assert.deepEqual([small.s, Math.abs(small.x), Math.abs(small.y)], [1, 0, 0], 'below 1x snaps back to centre');
  assert.deepEqual(clampView({ s: 99, x: 1e6, y: -1e6 }, 400, 225, 390, 844), { s: MAX_ZOOM, x: (400 * MAX_ZOOM - 390) / 2, y: -(225 * MAX_ZOOM - 844) / 2 });
  const c = clampView({ s: 2, x: 3, y: 500 }, 400, 225, 390, 844);
  assert.deepEqual([c.x, c.y], [3, 0], 'inside bounds is untouched; shorter than the screen stays centred');
});
