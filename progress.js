import { ID_PATTERN } from './data.js';

export const STORAGE_KEY = 'gtacompanion.visited.v1';
export const CHECKLIST_KEY = 'gtacompanion.checklist.v1';
export const MAX_IMPORT_BYTES = 1_000_000;

function loadIds(storage, key) {
  try {
    const ids = JSON.parse(storage.getItem(key) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && ID_PATTERN.test(id)) : []);
  } catch {
    return new Set();
  }
}

function saveIds(storage, key, ids) {
  try {
    storage.setItem(key, JSON.stringify([...ids]));
    return true;
  } catch {
    return false;
  }
}

export function loadVisited(storage) {
  return loadIds(storage, STORAGE_KEY);
}

export function saveVisited(storage, visited) {
  return saveIds(storage, STORAGE_KEY, visited);
}

export function loadChecklist(storage) {
  return loadIds(storage, CHECKLIST_KEY);
}

export function saveChecklist(storage, checklist) {
  return saveIds(storage, CHECKLIST_KEY, checklist);
}

export function stats(landmarks, done, categoryIds) {
  const isDone = typeof done === 'function' ? done : l => done.has(l.id);
  const per = new Map(categoryIds.map(id => [id, { done: 0, total: 0 }]));
  for (const l of landmarks) {
    const s = per.get(l.category);
    if (!s) continue;
    s.total++;
    if (isDone(l)) s.done++;
  }
  return per;
}

export function exportProgress(visited, checklist, now = new Date()) {
  return JSON.stringify({
    app: 'gtacompanion',
    version: 2,
    exportedAt: now.toISOString(),
    visited: [...visited].sort(),
    checklist: [...checklist].sort(),
  }, null, 2);
}

function checkedIds(list) {
  const ids = list.filter(id => typeof id === 'string' && ID_PATTERN.test(id));
  if (ids.length !== list.length) throw new Error('bad-entries');
  return ids;
}

export function parseImport(text) {
  if (typeof text !== 'string' || text.length > MAX_IMPORT_BYTES) throw new Error('too-big');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('not-json');
  }
  const version = data?.version;
  if (!data || data.app !== 'gtacompanion' || (version !== 1 && version !== 2) || !Array.isArray(data.visited)) {
    throw new Error('not-progress');
  }
  const rawChecklist = version === 2 ? data.checklist : [];
  if (!Array.isArray(rawChecklist)) throw new Error('not-progress');
  return { visited: new Set(checkedIds(data.visited)), checklist: new Set(checkedIds(rawChecklist)) };
}
