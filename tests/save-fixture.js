const enc = new TextEncoder();

function typed(content, data) {
  return { $content: content, $data: data };
}

function normalizeId(key) {
  const hex = key.replace(/^\$?0x/i, '').toLowerCase();
  return '$0x' + hex.padStart(8, '0');
}

export function buildSave(chunks) {
  const items = Object.entries(chunks).map(([key, value]) => {
    const id = normalizeId(key);
    let bytes;
    if (typeof value === 'string') bytes = enc.encode(value);
    else if (value instanceof Uint8Array) bytes = value;
    else bytes = enc.encode(JSON.stringify({ $0x7a47cb05: { [id]: value } }));
    return { id, hash: parseInt(id.slice(3), 16), bytes };
  });
  const r = items.length;
  let offset = 16 + r * 20;
  const total = offset + items.reduce((sum, item) => sum + item.bytes.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x5641534a, true);
  view.setUint32(4, 3, true);
  view.setUint32(8, r, true);
  view.setUint32(12, 0, true);
  items.forEach((item, k) => {
    const at = 16 + k * 20;
    view.setUint32(at, item.hash, true);
    view.setUint32(at + 4, 1, true);
    view.setUint32(at + 8, 0, true);
    view.setUint32(at + 12, offset, true);
    view.setUint32(at + 16, item.bytes.length, true);
    out.set(item.bytes, offset);
    offset += item.bytes.length;
  });
  return out;
}

export function inventoryChunk(entries, second = []) {
  const chunk = {};
  const table = list => ({
    $0x2c99b768: typed('int_array', list.map(([id]) => parseInt(id, 16))),
    $0xcab27d5f: typed('char_array', list.map(([, on]) => (on ? 1 : 0))),
  });
  if (entries.length) chunk.$0xbc515b02 = table(entries);
  if (second.length) chunk.$0xa474d047 = table(second);
  return chunk;
}

export function flagsChunk(entries) {
  return {
    $0xe7c7e525: entries.map(([hash, flags]) => ({
      $0xacec22be: { $data: '0x' + hash },
      $0x56df0684: flags,
    })),
  };
}

export function scoopChunk(specs) {
  const containers = [];
  const nodes = [];
  const list = [];
  for (const spec of specs) {
    const containerIndex = containers.length;
    containers.push({ $0x7efea5a0: { $data: '0x' + spec.hash } });
    const nodeIndex = nodes.length;
    const component = spec.component ?? (spec.type === 'lid' ? '0x2454c1f5' : '0x442eaf97');
    nodes.push({
      $0xc79e0379: spec.loop ? nodeIndex : 65535,
      $0x410c5e08: { $data: component },
      $0x38a05778: spec.open ? 1 : 0,
    });
    list.push({ $0xc70b07dd: containerIndex, $0xe3c18ce6: nodeIndex });
  }
  return { $0xf4d28191: list, $0xed72c8f1: containers, $0x96fbfaaf: nodes };
}

export function world({ char = {}, bool = {}, int = {}, ops = {} } = {}) {
  const scopes = [];
  const seconds = [];
  const firsts = [];
  const idx = (arr, value) => {
    let i = arr.indexOf(value);
    if (i < 0) i = arr.push(value) - 1;
    return i;
  };
  const root = {};
  const fields = [
    ['$0x456ae73c', char, 'char_array'],
    ['$0x77096582', bool, 'boolean'],
    ['$0x40ee3695', int, 'int_array'],
    ['$0x085ee24c', ops, 'int_array'],
  ];
  for (const [field, data, type] of fields) {
    const rows = [];
    for (const [scope, entries] of Object.entries(data)) {
      for (const [key, value] of Object.entries(entries)) {
        const [first, second] = key.split('/');
        rows.push({
          scope: idx(scopes, Number(scope)),
          second: idx(seconds, parseInt(second, 16)),
          first: idx(firsts, parseInt(first, 16)),
          value,
        });
      }
    }
    if (!rows.length) continue;
    root[field] = {
      $0x92f37a48: typed('int_array', rows.map(r => r.scope)),
      $0x4d20ff5b: typed('int_array', rows.map(r => r.second)),
      $0x46be9d78: typed('int_array', rows.map(r => r.first)),
      $0x450ce2f0: type === 'boolean' ? rows.map(r => r.value) : typed(type, rows.map(r => r.value)),
    };
  }
  root.$0x50983a95 = typed('int_array', scopes);
  root.$0x592f1d24 = typed('int_array', seconds);
  root.$0xe93457ea = typed('int_array', firsts);
  return root;
}
