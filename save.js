export const MAX_SAVE_BYTES = 32 * 1024 * 1024;

const MAGIC = 1447121738;
const TARGET_CHUNKS = ['$0xe4fcc5fa', '$0x0635cbd9', '$0x940e954d', '$0x5399d3f4'];
const SCOOP_TAIL = 65535;
const MAX_SCOOP_VISITS = 1_000_000;
const FLAG_PRESENT = 524288;
const FLAG_LOOT = 3584;
const SCOOP_DOORS = new Set(['0x442eaf97', '0x72a40c6d']);
const SCOOP_LID = '0x2454c1f5';

const fail = () => { throw new Error('not-save'); };
const hex8 = n => (n >>> 0).toString(16).padStart(8, '0');

function readChunks(bytes) {
  if (!(bytes instanceof Uint8Array)) fail();
  if (bytes.length < 16 || bytes.length > MAX_SAVE_BYTES) fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = off => view.getUint32(off, true);
  if (u32(0) !== MAGIC || u32(4) !== 3) fail();
  const primary = u32(8);
  const total = primary + u32(12);
  const tableEnd = 16 + total * 20;
  if (!(primary > 0 && tableEnd <= bytes.length)) fail();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks = {};
  let cursor = tableEnd;
  for (let k = 0; k < total; k++) {
    const at = 16 + k * 20;
    const start = u32(at + 12);
    const end = start + u32(at + 16);
    if (!(start < end && start >= cursor && end <= bytes.length)) fail();
    cursor = end;
    const id = '$0x' + hex8(u32(at));
    if (k >= primary || !TARGET_CHUNKS.includes(id)) continue;
    if (chunks[id]) fail();
    const json = JSON.parse(decoder.decode(bytes.subarray(start, end)));
    const payload = json?.$0x7a47cb05?.[id];
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail();
    chunks[id] = payload;
  }
  return chunks;
}

function typed(container, key, type) {
  const value = container[key];
  if (type === 'boolean') {
    if (!Array.isArray(value) || !value.every(v => typeof v === 'boolean')) fail();
    return value.map(Number);
  }
  if (value?.$content !== type) fail();
  const data = value.$data ?? [];
  if (!Array.isArray(data) || !data.every(Number.isSafeInteger)) fail();
  return data;
}

function collectedFlags(chunk) {
  const out = new Map();
  for (const id of ['$0xbc515b02', '$0xa474d047']) {
    const table = chunk[id];
    if (!table) continue;
    const ids = typed(table, '$0x2c99b768', 'int_array');
    const flags = typed(table, '$0xcab27d5f', 'char_array');
    if (ids.length !== flags.length) fail();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] >>> 0;
      out.set(id, (flags[i] & 1) !== 0 || out.get(id) === true);
    }
  }
  return out;
}

function scoped(worldChunk, field, type, scopes) {
  const result = new Map(scopes.map(id => [id, new Map()]));
  const table = worldChunk[field];
  if (!table) return result;
  const scopeList = typed(worldChunk, '$0x50983a95', 'int_array');
  const secondList = typed(worldChunk, '$0x592f1d24', 'int_array');
  const firstList = typed(worldChunk, '$0xe93457ea', 'int_array');
  const scopeIdx = typed(table, '$0x92f37a48', 'int_array');
  const secondIdx = typed(table, '$0x4d20ff5b', 'int_array');
  const firstIdx = typed(table, '$0x46be9d78', 'int_array');
  const values = typed(table, '$0x450ce2f0', type);
  if (![scopeIdx, secondIdx, firstIdx].every(list => list.length === values.length)) fail();
  for (let i = 0; i < values.length; i++) {
    const scope = scopeList[scopeIdx[i]];
    const second = secondList[secondIdx[i]];
    const first = firstList[firstIdx[i]];
    if (scope === undefined || second === undefined || first === undefined) fail();
    const target = result.get(scope >>> 0);
    if (!target) continue;
    const key = `${hex8(first)}/${hex8(second)}`;
    if (target.has(key)) fail();
    target.set(key, values[i]);
  }
  return result;
}

function flagsMap(chunk) {
  const out = new Map();
  const list = chunk?.$0xe7c7e525;
  if (list === undefined) return out;
  if (!Array.isArray(list)) fail();
  for (const item of list) {
    const raw = item?.$0xacec22be?.$data;
    const flags = item?.$0x56df0684;
    if (typeof raw !== 'string' || !/^0x[\da-f]{1,8}$/i.test(raw) || !Number.isSafeInteger(flags)) fail();
    const hash = raw.slice(2).toLowerCase().padStart(8, '0');
    if (out.has(hash)) fail();
    if (flags & FLAG_PRESENT) out.set(hash, flags);
  }
  return out;
}

function scoopMap(chunk, index) {
  const out = new Map();
  if (!chunk?.$0xf4d28191) return out;
  const entries = chunk.$0xf4d28191;
  const containers = chunk.$0xed72c8f1 ?? [];
  const nodes = chunk.$0x96fbfaaf ?? [];
  if (![entries, containers, nodes].every(Array.isArray)) fail();
  let visits = 0;
  for (const entry of entries) {
    const idx = entry.$0xc70b07dd;
    if (idx === SCOOP_TAIL) continue;
    if (!Number.isInteger(idx) || !containers[idx]) fail();
    const raw = containers[idx].$0x7efea5a0?.$data;
    if (typeof raw !== 'string' || !/^0x[\da-f]{1,8}$/i.test(raw)) continue;
    const mapping = index.scoopContainers[raw.slice(2).toLowerCase().padStart(8, '0')];
    if (!mapping) continue;
    const [markerKey, kind] = mapping;
    const seen = new Set();
    for (let x = entry.$0xe3c18ce6; x !== SCOOP_TAIL; x = nodes[x].$0xc79e0379) {
      if (++visits > MAX_SCOOP_VISITS) fail();
      if (!Number.isInteger(x) || !nodes[x] || seen.has(x)) fail();
      seen.add(x);
      const node = nodes[x];
      const component = node.$0x410c5e08?.$data?.toLowerCase();
      const open = node.$0x38a05778;
      const match = kind === 'doors' ? SCOOP_DOORS.has(component) : component === SCOOP_LID;
      if (match && typeof open === 'number' && open > 0 && open <= 1) {
        out.set(markerKey, kind === 'lid' ? 'native_scoop_crates' : 'native_scoop_containers');
      }
    }
  }
  return out;
}

function parse(bytes, index) {
  const chunks = readChunks(bytes);
  const collected = collectedFlags(chunks.$0xe4fcc5fa ?? {});
  const worldChunk = chunks.$0x0635cbd9 ?? {};
  const chars = scoped(worldChunk, '$0x456ae73c', 'char_array', [2439299055, 3766345154, 2293736063]);
  const worldValues = chars.get(2439299055);
  const trialValues = chars.get(2293736063);
  const bools = scoped(worldChunk, '$0x77096582', 'boolean', [1106332968, 2806771261, 4240986932]);
  const hoopValues = bools.get(1106332968);
  const meditationValues = bools.get(2806771261);
  const poolValues = bools.get(4240986932);
  const ints = scoped(worldChunk, '$0x40ee3695', 'int_array', [1019739057, 3607868412, 2233506915]);
  const shopValues = ints.get(1019739057);
  const seriesValues = ints.get(3607868412);
  const groupValues = ints.get(2233506915);
  const flags = flagsMap(chunks.$0x940e954d);
  const operations = scoped(worldChunk, '$0x085ee24c', 'int_array', [1591280980, 1994915241]);
  const operationValues = operations.get(1591280980);
  const valuableValues = operations.get(1994915241);
  const markers = new Map();
  const checklist = new Map();

  for (const [category, list] of Object.entries(index.inventory)) {
    for (const [key, hash] of Object.entries(list)) {
      const done = collected.get(parseInt(hash, 16));
      if (done !== undefined) markers.set(key, done);
    }
  }
  for (const [key] of scoopMap(chunks.$0x5399d3f4 ?? {}, index)) markers.set(key, true);
  for (const [key, hash] of Object.entries(index.hoops)) {
    const value = hoopValues.get('5b5eeffe/' + hash);
    if (value !== undefined) markers.set(key, value === 1);
  }
  for (const [key, hash] of Object.entries(index.poolTables)) {
    const value = poolValues.get('5b5eeffe/' + hash);
    if (value !== undefined) markers.set(key, value === 1);
  }
  for (const [key, hash] of Object.entries(index.racingTrials)) {
    const value = trialValues.get('5b5eeffe/' + hash);
    if (value !== undefined && value >= 0 && value <= 4) markers.set(key, value > 0);
  }
  for (const [key, hash] of Object.entries(index.rangeLevels)) {
    const value = trialValues.get(hash);
    if (value !== undefined && value >= 0 && value <= 4) checklist.set(key, value > 0);
  }
  for (const [key, hash] of Object.entries(index.wymanCars)) {
    const value = collected.get(parseInt(hash, 16));
    if (value !== undefined) checklist.set(key, value);
  }
  for (const [key, hashes] of Object.entries(index.meditations)) {
    const values = hashes.map(hash => meditationValues.get('5b5eeffe/' + hash));
    const done = values.includes(1);
    if (done || values.every(value => value === 0)) markers.set(key, done);
  }
  for (const [category, list] of Object.entries(index.sets)) {
    for (const [key, hashes] of Object.entries(list)) {
      const values = hashes.map(hash => collected.get(parseInt(hash, 16)));
      if (values.every(value => value !== undefined)) markers.set(key, values.every(Boolean));
    }
  }
  for (const list of Object.values(index.stunts)) {
    for (const [key, [hash, check]] of Object.entries(list)) {
      const value = worldValues.get('5b5eeffe/' + hash);
      if (value === undefined) continue;
      markers.set(key, (value & 1) !== 0);
      if (check) checklist.set(check, (value & 2) !== 0);
    }
  }
  for (const [category, list] of Object.entries(index.drones)) {
    const multi = list.length > 1;
    for (const [first, second, key, check] of list) {
      const value = worldValues.get(`${first}/${second}`);
      if (value === undefined) continue;
      if (multi) checklist.set(key, (value & 1) !== 0);
      else markers.set(category, (value & 1) !== 0);
      if (check) checklist.set(check, (value & 2) !== 0);
    }
  }
  for (const [category, list] of Object.entries(index.operations)) {
    for (const [key, hash] of Object.entries(list)) {
      const full = hash + '/00000000';
      const value = operationValues.get(full);
      if (value !== undefined && value >= 0) markers.set(key, value > 0);
      const valuables = index.valuables[key];
      const found = valuableValues.get(full);
      if (!valuables || found === undefined || found < 0 || found > valuables.total) continue;
      if ('keys' in valuables && (found === 0 || found === valuables.total)) {
        for (const item of valuables.keys) checklist.set(`robbery:${key}:${item}`, found > 0);
        if ('splitSafes' in valuables) checklist.set(`robbery:${key}:safes`, false);
      }
    }
  }
  const groupDone = data => {
    const out = new Map();
    for (const [group, items] of Object.entries(data)) {
      const entries = Object.entries(items);
      const eligible = new Set();
      for (const [loc, hash] of entries) {
        out.set(loc, undefined);
        const count = shopValues.get('5b5eeffe/' + hash);
        if (count !== 0 || ((flags.get(hash) ?? 0) & FLAG_LOOT)) eligible.add(loc);
      }
      const done = groupValues.get('5b5eeffe/' + group);
      if (done === undefined || done < 0 || done > eligible.size) continue;
      for (const [loc] of entries) {
        if (done > 0 && eligible.has(loc) && done !== eligible.size) continue;
        out.set(loc, done > 0 && eligible.has(loc));
      }
    }
    return out;
  };
  const stickUps = groupDone(index.stickUps);
  const smashGrabs = groupDone(index.smashNGrabs);
  const robberyBits = { cashRegisters: 512, cashDrawers: 512, safes: 1024, vaults: 2048 };
  for (const list of Object.values(index.robberies)) {
    for (const [key, hash] of Object.entries(list)) {
      const count = shopValues.get('5b5eeffe/' + hash);
      const itemFlags = flags.get(hash);
      const looted = itemFlags !== undefined && (itemFlags & FLAG_LOOT) !== 0;
      if (stickUps.has(key)) {
        const done = stickUps.get(key);
        if (done !== undefined) markers.set(key, done);
      } else if (smashGrabs.get(key)) {
        markers.set(key, true);
      } else if (looted || (count !== undefined && count >= 0)) {
        markers.set(key, looted || (count ?? 0) > 0);
      }
      if (itemFlags !== undefined) {
        for (const target of index.robberyTargets[key] ?? []) {
          checklist.set(`robbery:${key}:${target}`, (itemFlags & robberyBits[target]) !== 0);
        }
      }
    }
  }
  for (const { id, total, markerKeys, checklistKeys } of Object.values(index.raceSeries)) {
    const done = seriesValues.get('5b5eeffe/' + id);
    if (done === undefined || done < 0 || done > total) continue;
    if (done === 0 || done === total) {
      for (const key of markerKeys) markers.set(key, done === total);
      for (const key of checklistKeys) checklist.set(key, done === total);
    }
  }
  return { markers, checklist };
}

export function parseSave(bytes, index) {
  try {
    return parse(bytes, index);
  } catch {
    throw new Error('not-save');
  }
}

export function mergeSaveProgress(visited, markers) {
  const next = new Set(visited);
  let added = 0;
  let removed = 0;
  for (const [id, done] of markers) {
    const has = next.has(id);
    if (done && !has) {
      next.add(id);
      added++;
    } else if (!done && has) {
      next.delete(id);
      removed++;
    }
  }
  return { next, added, removed };
}
