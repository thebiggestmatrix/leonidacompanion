import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildSave, inventoryChunk, flagsChunk } from './save-fixture.js';

const saveIndex = JSON.parse(readFileSync(new URL('../data/gtavi-save-index.json', import.meta.url), 'utf8'));
const cardEntries = Object.entries(saveIndex.inventory.native_cards_jack_of_hearts);

const root = fileURLToPath(new URL('..', import.meta.url));
const shots = process.env.SHOTS_DIR;
const PORT = Number(process.env.E2E_PORT ?? 8765);
const tmp = `${root}tests/.tmp/${PORT}`;
const URL_ = `http://127.0.0.1:${PORT}/`;
let server, browser;

before(async () => {
  server = spawn('python', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(URL_)).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await chromium.launch();
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  server?.kill();
  rmSync(tmp, { recursive: true, force: true });
});

async function open(viewport = { width: 1440, height: 900 }, hash = '', lang = 'pl') {
  const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  if (lang) await ctx.addInitScript(l => { if (!localStorage.getItem('gtacompanion.lang.v1')) localStorage.setItem('gtacompanion.lang.v1', l); }, lang);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(URL_ + hash);
  await page.waitForSelector('body.ready');
  return { ctx, page, errors };
}

const overall = page => page.locator('#overall-done').textContent();

test('loads map, markers and stats without errors', async () => {
  const { ctx, page, errors } = await open();
  assert.equal(await overall(page), '0');
  assert.ok(Number((await page.locator('#overall-total').textContent()).replace(/\s/g, '')) > 3000);
  assert.ok(await page.locator('#categories li[data-cat]').count() > 600);
  assert.ok(await page.locator('#categories details.group').count() > 40);
  await page.locator('.leaflet-tile-loaded').first().waitFor();
  const on = id => page.evaluate(id => document.querySelector(`#categories input[data-cat="${id}"]`).checked, id);
  assert.equal(await on('native_doubloons'), true, 'collectibles on by default');
  assert.equal(await on('other'), false, 'gtadb buildings off by default');
  assert.equal(await on('hotels'), false);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-section="vehicles"] input[data-cat]')].some(i => i.checked)), false, 'vehicle spawns off by default');
  const broken = await page.evaluate(() => [...document.querySelectorAll('#categories img.cat-icon')].filter(i => i.complete && !i.naturalWidth).length);
  assert.equal(broken, 0, 'every blip icon loads');
  const painted = await page.evaluate(() => {
    const c = document.querySelector('.leaflet-overlay-pane canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let white = 0, outline = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {
      if (d[i + 3] < 200) continue;
      if (d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) white++;
      else if (d[i] < 50 && d[i + 1] < 50 && d[i + 2] < 50) outline++;
    }
    return { white, outline };
  });
  assert.ok(painted.white > 200 && painted.outline > 200, `blip glyphs with dark outlines are painted ${JSON.stringify(painted)}`);
  const tint = await page.evaluate(async () => {
    const img = document.querySelector('#categories li[data-cat="native_doubloons"] img.cat-icon');
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let colored = 0, white = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 200) continue;
      const max = Math.max(d[i], d[i + 1], d[i + 2]), min = Math.min(d[i], d[i + 1], d[i + 2]);
      if (max > 120 && max - min > 80) colored++;
      if (min > 235) white++;
    }
    return { src: img.src.slice(0, 22), colored, white };
  });
  assert.equal(tint.src, 'data:image/png;base64,');
  assert.ok(tint.colored > 50 && tint.white === 0, `collectible blip is tinted ${JSON.stringify(tint)}`);
  if (shots) await page.screenshot({ path: `${shots}/desktop.png` });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('named landmarks and GTAVIMap markers sit on land in the tiles the app requests', async () => {
  const { ctx, page } = await open();
  const result = await page.evaluate(async () => {
    const { TILE_URL, parseLandmarks } = await import('/data.js');
    const { parseGtavimap } = await import('/data.js');
    const game = parseGtavimap(await (await fetch('/data/gtavimap.pl.json')).json()).markers.filter(m => !/boat|underwater|fish|shipwreck|buoy|reef/i.test(m.category));
    const step = Math.floor(game.length / 300);
    const all = parseLandmarks(await (await fetch('/data/landmarks.json')).json()).filter(l => l.known).slice(0, 300).concat(game.filter((_, i) => i % step === 0));
    const z = 6, scale = 2 ** z / 32;
    const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const g = canvas.getContext('2d', { willReadFrequently: true });
    let land = 0, missing = 0;
    for (const l of all) {
      const px = (l.x + 16384) * scale, py = (16384 - l.y) * scale;
      const url = TILE_URL.replaceAll('{z}', z).replace('{x}', Math.floor(px / 256)).replace('{y}', Math.floor(py / 256));
      const img = new Image();
      img.src = url;
      try { await img.decode(); } catch { missing++; continue; }
      g.drawImage(img, 0, 0);
      const [r, gg, b] = g.getImageData(Math.floor(px % 256), Math.floor(py % 256), 1, 1).data;
      if (Math.abs(r - 47) + Math.abs(gg - 144) + Math.abs(b - 176) > 40) land++;
    }
    return { land, missing, total: all.length };
  });
  assert.equal(result.missing, 0, JSON.stringify(result));
  assert.ok(result.land / result.total > 0.95, JSON.stringify(result));
  await ctx.close();
});

test('search -> select -> mark visited persists across reload; deep link works', async () => {
  const { ctx, page, errors } = await open();
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
  await page.keyboard.type('dominion');
  await page.locator('.result').first().waitFor();
  assert.equal(await page.locator('#browse').isHidden(), true);
  await page.keyboard.press('Enter');
  await page.locator('#card').waitFor();
  assert.equal(await page.locator('#card-title').textContent(), 'Dominion Hotel');
  assert.equal(new URL(page.url()).hash, '#L25');
  await page.locator('#card-visit').click();
  assert.equal(await page.locator('#card-visit').getAttribute('aria-pressed'), 'true');
  assert.equal(await overall(page), '0', 'hidden gtadb categories are not counted');
  await page.locator('#q').fill('');
  await page.locator('details.group[data-group="gtadb"] .group-check').check();
  assert.equal(await overall(page), '1');
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0, null, { timeout: 15000 });
  await page.locator('#photo-tabs button', { hasText: 'W realu' }).click();
  assert.match(await page.locator('#card-img').getAttribute('src'), /L25,rl\.jpg$/);
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0, null, { timeout: 15000 });
  await page.waitForTimeout(800);
  if (shots) await page.screenshot({ path: `${shots}/card.png` });
  await page.locator('#q').fill('');
  await page.locator('label:has(input[value="done"])').click();
  await page.locator('#card-close').click();
  await page.waitForTimeout(300);
  if (shots) await page.screenshot({ path: `${shots}/filter-done.png` });
  await page.locator('label:has(input[value="all"])').click();
  await page.evaluate(() => { location.hash = '#L25'; });
  await page.locator('#card').waitFor();

  await page.reload();
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  assert.equal(await page.locator('#card-title').textContent(), 'Dominion Hotel', 'deep link reopens card');
  assert.equal(await page.locator('#card-visit').getAttribute('aria-pressed'), 'true');
  assert.equal(await overall(page), '1');

  await page.keyboard.press('Escape');
  await page.locator('#card').waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('filters and category toggles change the overall totals', async () => {
  const { ctx, page } = await open();
  const total = async () => Number((await page.locator('#overall-total').textContent()).replace(/\s/g, ''));
  const before_ = await total();
  const group = page.locator('details.group[data-group="exploration"]');
  await group.locator('summary .group-name').click();
  assert.equal(await group.getAttribute('open'), '');
  await page.locator('#categories input[data-cat="native_doubloons"]').uncheck();
  const withoutDoubloons = await total();
  assert.ok(withoutDoubloons < before_);
  assert.equal(await group.locator('summary .group-check').evaluate(i => i.indeterminate), true);
  await page.reload();
  await page.waitForSelector('body.ready');
  assert.equal(await total(), withoutDoubloons, 'category choice survives reload');
  await group.locator('summary .group-check').check();
  assert.equal(await total(), before_);
  await group.locator('summary .group-check').uncheck();
  assert.ok(await total() < withoutDoubloons);
  await group.locator('summary .group-check').check();
  const vehicles = page.locator('[data-section="vehicles"] > summary .group-check');
  await vehicles.check();
  assert.ok(await total() > before_ + 10000, 'vehicle spawns add thousands of markers');
  await vehicles.uncheck();
  assert.equal(await total(), before_);
  await page.locator('label:has(input[value="done"])').click();
  assert.equal(await page.locator('input[value="done"]').isChecked(), true);
  await page.locator('#q').fill('zzzzqqq');
  await page.locator('.results .empty').waitFor();
  await ctx.close();
});

test('collectible card: screenshot, collected label, progress persists; keypad door shows its code', async () => {
  const { ctx, page, errors } = await open();
  await page.locator('#q').fill('Lexi Campbell - Złoty');
  await page.locator('.result').first().click();
  await page.locator('#card').waitFor();
  assert.equal(await page.locator('#card-title').textContent(), 'Lexi Campbell - Złoty');
  assert.equal(new URL(page.url()).hash, '#card_jack_of_hearts_lexi_campbell_gold');
  assert.match(await page.locator('#card-img').getAttribute('src'), /^media\/shots\/native_card_514c6370\.webp$/);
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0, null, { timeout: 15000 });
  await page.waitForTimeout(1200);
  const gold = await page.evaluate(() => {
    const c = document.querySelector('.leaflet-overlay-pane canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && Math.abs(d[i] - 255) + Math.abs(d[i + 1] - 198) + Math.abs(d[i + 2] - 26) < 40) n++;
    return n;
  });
  assert.ok(gold > 20, `card blip painted in gold (${gold})`);
  assert.match(await page.locator('#card-visit').textContent(), /Oznacz jako zebrane/);
  await page.locator('#card-visit').click();
  assert.match(await page.locator('#card-visit').textContent(), /^Zebrane$/);
  assert.equal(await overall(page), '1');
  if (shots) await page.screenshot({ path: `${shots}/collectible.png` });
  await page.reload();
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  assert.equal(await page.locator('#card-visit').getAttribute('aria-pressed'), 'true');
  assert.equal(await overall(page), '1');

  await page.locator('#q').fill('Garaż w sadzie');
  await page.locator('.result').first().click();
  await page.waitForFunction(() => document.getElementById('card-title').textContent.startsWith('Garaż w sadzie'));
  assert.equal(await page.locator('#card-rl .code').textContent(), '360782');
  assert.match(await page.locator('#card-area').textContent(), /Bobcat/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('import: valid replaces after confirm, hostile and broken files are rejected', async () => {
  const { ctx, page, errors } = await open();
  const dir = tmp;
  mkdirSync(dir, { recursive: true });
  const good = `${dir}/good.json`, bad = `${dir}/bad.json`, xss = `${dir}/xss.json`;
  writeFileSync(good, JSON.stringify({ app: 'gtacompanion', version: 1, visited: ['L25', 'L1'] }));
  writeFileSync(bad, '{nope');
  writeFileSync(xss, JSON.stringify({ app: 'gtacompanion', version: 1, visited: ['<img src=x onerror=window.pwned=1>'] }));

  await page.setInputFiles('#import-file', bad);
  await page.locator('#toast.show').waitFor();
  assert.match(await page.locator('#toast').textContent(), /JSON/);

  await page.setInputFiles('#import-file', xss);
  await page.waitForFunction(() => /niepoprawne/.test(document.getElementById('toast').textContent));
  assert.equal(await page.evaluate(() => window.pwned), undefined);

  await page.setInputFiles('#import-file', good);
  await page.locator('#confirm[open]').waitFor();
  await page.locator('#confirm button[value="cancel"]').click();
  assert.equal(await page.evaluate(() => localStorage.getItem('gtacompanion.visited.v1')), null, 'cancel keeps progress untouched');

  await page.setInputFiles('#import-file', good);
  assert.equal(await page.locator('#confirm-text').textContent(), 'Zaliczone teraz: 0 miejsc. W pliku: 2 miejsca. Obecny postęp zostanie zastąpiony.');
  await page.locator('#confirm-ok').click();
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Wczytano postęp: 2 miejsca.');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]').length === 2);

  await page.locator('#settings-open').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export').click()]);
  const exported = JSON.parse(await (await download.createReadStream()).toArray().then(b => Buffer.concat(b).toString()));
  assert.deepEqual(exported.visited, ['L1', 'L25']);

  await page.locator('#reset').click();
  await page.locator('#confirm-ok').click();
  await page.waitForFunction(() => document.getElementById('overall-done').textContent === '0');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('save import: settings picker previews changes, cancels safely, applies and rejects junk', async () => {
  const [markKey, markHash] = cardEntries[0];
  const [unmarkKey, unmarkHash] = cardEntries[1];
  const [stayKey, stayHash] = cardEntries[2];
  const saveBytes = buildSave({ $0xe4fcc5fa: inventoryChunk([[markHash, true], [unmarkHash, false], [stayHash, false]]) });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const absentKey = cardEntries[3][0];
  await ctx.addInitScript(([k, ids]) => {
    localStorage.setItem('gtacompanion.lang.v1', 'pl');
    if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify(ids));
  }, ['gtacompanion.visited.v1', [unmarkKey, absentKey, 'L25']]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(URL_);
  await page.waitForSelector('body.ready');

  await page.locator('#settings-open').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#save-import').click()]);
  await chooser.setFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  assert.equal(await page.locator('#save-filename').textContent(), 'SARC0000');
  assert.equal(await page.locator('#save-added').textContent(), '1');
  assert.equal(await page.locator('#save-removed').textContent(), '1');
  assert.equal(await page.locator('#save-details').evaluate(d => d.open), false);
  await page.locator('#save-details summary').click();
  assert.ok((await page.locator('#save-summary').textContent()).includes('1/3'));
  assert.equal(await page.evaluate(() => document.getElementById('save-dialog').contains(document.activeElement)), true, 'focus moves into dialog');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.equal(await page.locator('#settings').evaluate(d => d.open), true, 'Escape closes only preview');

  await page.locator('#save-file').setInputFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.locator('#save-cancel').click();
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort()), ['L25', absentKey, unmarkKey].sort(), 'cancel keeps progress');

  await page.locator('#save-file').setInputFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.locator('#save-apply').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]').includes(key), markKey);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort());
  assert.deepEqual(stored, ['L25', absentKey, markKey].sort(), 'apply marks true, unmarks false, keeps absent and unsupported');
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.match(await page.locator('#toast').textContent(), /zapis/i);

  await page.reload();
  await page.waitForSelector('body.ready');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort()), ['L25', absentKey, markKey].sort());

  await page.locator('#settings-open').click();
  await page.locator('#save-file').setInputFiles({ name: '<img src=x onerror=window.pwned=1>', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  assert.equal(await page.locator('#save-filename').textContent(), '<img src=x onerror=window.pwned=1>');
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  await page.locator('#save-cancel').click();

  await page.locator('#save-file').setInputFiles({ name: 'SARC0001', mimeType: 'application/octet-stream', buffer: Buffer.from('JUNK') });
  await page.waitForFunction(() => /zapis GTA VI/i.test(document.getElementById('toast').textContent));
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort()), ['L25', absentKey, markKey].sort(), 'bad file changes nothing');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile save import dialog fits the screen and applies', async () => {
  const [markKey, markHash] = cardEntries[0];
  const saveBytes = buildSave({ $0xe4fcc5fa: inventoryChunk([[markHash, true]]) });
  const { ctx, page, errors } = await open({ width: 390, height: 844 });
  await page.locator('#settings-open').click();
  await page.locator('#settings[open]').waitFor();
  await page.locator('#save-file').setInputFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.locator('#save-dialog').evaluate(d => Promise.all(d.getAnimations().map(a => a.finished)));
  const box = await page.locator('#save-dialog').boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 846 && box.width <= 390, JSON.stringify(box));
  assert.equal(await page.locator('#save-apply').isVisible(), true);
  await page.locator('#save-apply').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]').includes(key), markKey);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('save import: dropping one file opens preview, multiple files are rejected, open dialogs block drops', async () => {
  const [, markHash] = cardEntries[0];
  const saveBytes = buildSave({ $0xe4fcc5fa: inventoryChunk([[markHash, true]]) });
  const b64 = Buffer.from(saveBytes).toString('base64');
  const { ctx, page, errors } = await open({ width: 1440, height: 900 });
  const enter = await page.evaluate(b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'SARC0000'));
    const ev = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.dispatchEvent(ev);
    return { hidden: document.getElementById('save-drop').hidden, prevented: ev.defaultPrevented };
  }, b64);
  assert.equal(enter.hidden, false);
  assert.equal(enter.prevented, true);
  await page.evaluate(b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'SARC0000'));
    document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, b64);
  await page.locator('#save-dialog[open]').waitFor();
  assert.equal(await page.locator('#save-drop').evaluate(e => e.hidden), true);
  await page.locator('#save-cancel').click();

  const esc = await page.evaluate(b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'SARC0000'));
    document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const before = document.getElementById('save-drop').hidden;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { before, after: document.getElementById('save-drop').hidden };
  }, b64);
  assert.equal(esc.before, false);
  assert.equal(esc.after, true);

  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['a'], 'one.SARC'));
    dt.items.add(new File(['b'], 'two.SARC'));
    document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await page.waitForFunction(() => /jeden plik/i.test(document.getElementById('toast').textContent));
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);

  await page.locator('#settings-open').click();
  await page.locator('#settings[open]').waitFor();
  const blocked = await page.evaluate(b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'SARC0000'));
    document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const hidden = document.getElementById('save-drop').hidden;
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.dispatchEvent(over);
    document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return { hidden, overPrevented: over.defaultPrevented };
  }, b64);
  assert.equal(blocked.hidden, true);
  assert.equal(blocked.overPrevented, true, 'dragover is cancelled even when a dialog blocks the drop');
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('save import: a slower earlier file does not overwrite a newer preview', async () => {
  const [, hashA] = cardEntries[0];
  const [, hashB] = cardEntries[1];
  const bytesA = buildSave({ $0xe4fcc5fa: inventoryChunk([[hashA, true]]) });
  const bytesB = buildSave({ $0xe4fcc5fa: inventoryChunk([[hashB, true]]) });
  const { ctx, page, errors } = await open({ width: 1440, height: 900 });
  let requests = 0;
  await page.route('**/data/gtavi-save-index.json', async route => {
    requests++;
    if (requests === 1) await new Promise(r => setTimeout(r, 400));
    await route.continue();
  });
  await page.locator('#settings-open').click();
  await page.locator('#save-file').setInputFiles({ name: 'older.SARC', mimeType: 'application/octet-stream', buffer: Buffer.from(bytesA) });
  await page.locator('#save-file').setInputFiles({ name: 'newer.SARC', mimeType: 'application/octet-stream', buffer: Buffer.from(bytesB) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('#save-filename').textContent(), 'newer.SARC');
  await page.locator('#save-apply').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]').includes(key), cardEntries[1][0]);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]').includes(key), cardEntries[0][0]), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('save import: the rejection message is visible above the open settings sheet', async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { ctx, page, errors } = await open(viewport);
    await page.locator('#settings-open').click();
    await page.locator('#save-file').setInputFiles({ name: 'sdimg_SAVEDATASARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from('JUNK') });
    await page.locator('#toast.show').waitFor();
    await page.waitForTimeout(900);
    const seen = await page.evaluate(() => {
      const box = document.getElementById('toast');
      const r = box.getBoundingClientRect();
      box.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      box.style.pointerEvents = '';
      return { onTop: top === box, inside: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, centered: Math.abs(r.x + r.width / 2 - innerWidth / 2) < 2, opacity: getComputedStyle(box).opacity };
    });
    assert.deepEqual(seen, { onTop: true, inside: true, centered: true, opacity: '1' }, `${viewport.width}px`);
    await page.locator('#settings-close').click();
    await page.locator('#settings').evaluate(d => d.open).then(isOpen => assert.equal(isOpen, false));
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('save import: storage write failure shows an error, not success', async () => {
  const [, hash] = cardEntries[0];
  const saveBytes = buildSave({ $0xe4fcc5fa: inventoryChunk([[hash, true]]) });
  const { ctx, page, errors } = await open({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gtacompanion.visited.v1') throw new DOMException('quota', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await page.locator('#settings-open').click();
  await page.locator('#save-file').setInputFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.locator('#save-apply').click();
  await page.waitForFunction(() => /Nie udało się zapisać/.test(document.getElementById('toast').textContent));
  assert.match(await page.locator('#toast').textContent(), /Nie udało się zapisać/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('android back closes the save preview before settings', async () => {
  const [, hash] = cardEntries[0];
  const saveBytes = buildSave({ $0xe4fcc5fa: inventoryChunk([[hash, true]]) });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    let back;
    window.fireBack = () => back();
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        Filesystem: { writeFile: async () => ({ uri: 'file:///cache/x' }) },
        Share: { share: async () => {} },
        App: { addListener: (name, fn) => { if (name === 'backButton') back = fn; }, exitApp: () => {} },
        Updater: { addListener() {}, check: async () => ({}) },
      },
    };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(URL_);
  await page.waitForSelector('body.ready');
  await page.locator('#settings-open').click();
  await page.locator('#settings[open]').waitFor();
  await page.locator('#save-file').setInputFiles({ name: 'SARC0000', mimeType: 'application/octet-stream', buffer: Buffer.from(saveBytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.evaluate(() => window.fireBack());
  assert.equal(await page.locator('#save-dialog').evaluate(d => d.open), false);
  assert.equal(await page.locator('#settings').evaluate(d => d.open), true);
  await page.evaluate(() => window.fireBack());
  assert.equal(await page.locator('#settings').evaluate(d => d.open), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('save import counts checklist, previews checklist rows and backup round-trips checklist', async () => {
  const [cardKey, cardHash] = cardEntries[0];
  const [wymanKey, wymanHash] = Object.entries(saveIndex.wymanCars)[0];
  const robRegion = 'native_shop_region_f8821000_1986212868';
  const robHash = Object.values(saveIndex.robberies).map(list => list[robRegion]).find(Boolean);
  assert.ok(saveIndex.robberyTargets[robRegion].includes('cashRegisters'));
  const bytes = buildSave({
    $0xe4fcc5fa: inventoryChunk([[cardHash, true], [wymanHash, true]]),
    $0x940e954d: flagsChunk([[robHash, 524288 | 512]]),
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(([k, ids]) => {
    localStorage.setItem('gtacompanion.lang.v1', 'pl');
    if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify(ids));
  }, ['gtacompanion.checklist.v1', ['stunt_challenge_32417154']]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(URL_);
  await page.waitForSelector('body.ready');
  await page.locator('#settings-open').click();
  await page.locator('#save-file').setInputFiles({ name: 'SARC0010', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await page.locator('#save-dialog[open]').waitFor();
  assert.equal(await page.locator('#save-added').textContent(), '3');
  assert.equal(await page.locator('#save-removed').textContent(), '0');
  await page.locator('#save-details summary').click();
  assert.match(await page.locator('#save-summary').textContent(), /Kasa/);
  await page.locator('#save-cancel').click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1'))), ['stunt_challenge_32417154']);

  await page.locator('#save-file').setInputFiles({ name: 'SARC0010', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await page.locator('#save-dialog[open]').waitFor();
  await page.locator('#save-apply').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1') || '[]').includes(key), wymanKey);
  const checklist = await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1')).sort());
  assert.deepEqual(checklist, [`robbery:${robRegion}:cashRegisters`, 'stunt_challenge_32417154', wymanKey].sort());
  const visited = await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort());
  assert.deepEqual(visited, [cardKey].sort());

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export').click()]);
  const exported = JSON.parse(await (await download.createReadStream()).toArray().then(b => Buffer.concat(b).toString()));
  assert.equal(exported.version, 2);
  assert.deepEqual(exported.checklist, checklist);
  await page.locator('#reset').click();
  await page.locator('#confirm-ok').click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1') || '[]').length === 0);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1') || '[]')), []);

  const dir = tmp;
  mkdirSync(dir, { recursive: true });
  const backup = `${dir}/backup-v2.json`;
  writeFileSync(backup, JSON.stringify(exported));
  await page.locator('#import-file').setInputFiles(backup);
  await page.locator('#confirm[open]').waitFor();
  await page.locator('#confirm-ok').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1') || '[]').includes(key), wymanKey);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).sort()), [cardKey].sort());
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('card checklist: challenge toggles persist without completing the marker; range completes from all levels', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#native_stuntjump_f989b000_171766542');
  await page.locator('#card').waitFor();
  const box = page.locator('#card-checklist input[type=checkbox]');
  await page.locator('#card-checklist').waitFor();
  assert.equal(await box.count(), 1);
  const challengeText = await page.locator('#card-checklist').textContent();
  assert.match(challengeText, /skok nad pociągiem/);
  assert.match(challengeText, /Wyzwanie skoku kaskaderskiego/);
  assert.equal(await page.locator('#card-visit').isVisible(), true, 'challenge-only marker keeps direct button');
  await box.check();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1'))), ['stunt_challenge_32417154']);
  assert.equal(await page.locator('#card-visit').getAttribute('aria-pressed'), 'false');
  await page.reload();
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  assert.equal(await page.locator('#card-checklist input[type=checkbox]').isChecked(), true);
  assert.deepEqual(errors, []);
  await ctx.close();

  const second = await open({ width: 1440, height: 900 }, '#native_catalog_7b86b5d0');
  const p = second.page;
  await p.locator('#card').waitFor();
  await p.locator('#card-checklist').waitFor();
  const boxes = p.locator('#card-checklist input[type=checkbox]');
  assert.equal(await boxes.count(), 4);
  assert.equal(await p.locator('#card-visit').isVisible(), false, 'trackable marker hides direct button');
  for (let i = 0; i < 4; i++) await boxes.nth(i).check();
  assert.match(await p.locator('#categories li[data-cat="native_region_shooting_ranges"] .cat-count').textContent(), /^1\s*\//);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1')).length), 4);
  await boxes.nth(0).uncheck();
  assert.match(await p.locator('#categories li[data-cat="native_region_shooting_ranges"] .cat-count').textContent(), /^0\s*\//);
  assert.deepEqual(second.errors, []);
  await second.ctx.close();

  const venue = await open({ width: 1440, height: 900 }, '#race_meet_rallycross_loop');
  await venue.page.locator('#card').waitFor();
  await venue.page.locator('#card-checklist').waitFor();
  assert.equal(await venue.page.locator('#card-checklist .check-summary').count(), 0, 'race meet rows have no summary line');
  assert.ok(await venue.page.locator('#card-checklist input[type=checkbox]').count() >= 1);
  await venue.ctx.close();
});

test('checklist storage failures show an error instead of success', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#native_stuntjump_f989b000_171766542');
  await page.locator('#card').waitFor();
  await page.evaluate(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gtacompanion.checklist.v1') throw new DOMException('quota', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  const box = page.locator('#card-checklist input[type=checkbox]');
  await box.check();
  await page.waitForFunction(() => /Nie udało się zapisać/.test(document.getElementById('toast').textContent));
  assert.equal(await box.isChecked(), true);
  assert.deepEqual(errors, []);
  await ctx.close();

  const second = await open({ width: 1440, height: 900 });
  const p = second.page;
  await p.evaluate(() => {
    localStorage.setItem('gtacompanion.visited.v1', JSON.stringify(['L25']));
    localStorage.setItem('gtacompanion.checklist.v1', JSON.stringify(['stunt_challenge_32417154']));
  });
  await p.reload();
  await p.waitForSelector('body.ready');
  await p.evaluate(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gtacompanion.checklist.v1') throw new DOMException('quota', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await p.locator('#settings-open').click();
  await p.locator('#reset').click();
  await p.locator('#confirm-ok').click();
  await p.waitForFunction(() => /Nie udało się zapisać/.test(document.getElementById('toast').textContent));
  assert.match(await p.locator('#toast').textContent(), /Nie udało się zapisać/);
  assert.deepEqual(second.errors, []);
  await second.ctx.close();
});

test('card checklist: robbery marker shows localized target checkboxes', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#native_catalog_4647837b');
  await page.locator('#card').waitFor();
  await page.locator('#card-checklist').waitFor();
  const text = await page.locator('#card-checklist').textContent();
  assert.match(text, /Kasa/);
  assert.match(text, /Sejf/);
  const boxes = page.locator('#card-checklist input[type=checkbox]');
  assert.equal(await boxes.count(), 2);
  await boxes.first().check();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.checklist.v1'))), ['robbery:native_catalog_4647837b:cashRegisters']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile card checklist stays usable without horizontal overflow', async () => {
  const { ctx, page, errors } = await open({ width: 390, height: 844 }, '#native_stuntjump_f989b000_171766542');
  await page.locator('#card').waitFor();
  await page.locator('#card-checklist input[type=checkbox]').waitFor();
  await page.locator('#card-checklist input[type=checkbox]').check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('#card-checklist input[type=checkbox]').isChecked(), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('corrupt localStorage does not break the app', async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('gtacompanion.visited.v1', '{garbage'));
  const page = await ctx.newPage();
  await page.goto(URL_);
  await page.waitForSelector('body.ready');
  assert.equal(await overall(page), '0');
  await ctx.close();
});

test('unknown or hostile hash is ignored', async () => {
  const { ctx, page, errors } = await open(undefined, '#%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
  await page.locator('#card').waitFor({ state: 'hidden', timeout: 2000 });
  for (const h of ['#L999999', '#__proto__', '#constructor', '#toString', '#' + 'a'.repeat(5000)]) {
    await page.evaluate(h => { location.hash = h; }, h);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#card').isHidden(), true, h.slice(0, 20));
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile: bottom sheet expands, result opens card, no horizontal overflow', async () => {
  const { ctx, page, errors } = await open({ width: 390, height: 844 });
  assert.equal(await page.locator('#categories').isVisible(), false);
  if (shots) await page.screenshot({ path: `${shots}/mobile.png` });
  await page.locator('#panel-toggle').click();
  assert.equal(await page.locator('#panel-toggle').getAttribute('aria-expanded'), 'true');
  await page.locator('#categories').waitFor();
  if (shots) await page.screenshot({ path: `${shots}/mobile-open.png` });
  await page.locator('#q').fill('dominion');
  await page.locator('.result').first().click();
  await page.locator('#card').waitFor();
  await page.waitForTimeout(1000);
  if (shots) await page.screenshot({ path: `${shots}/mobile-card.png` });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('android shell (mocked Capacitor plugins): export goes through share sheet, back button closes layers then exits', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    window.calls = [];
    let back;
    window.fireBack = () => back();
    window.shareMode = 'ok';
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        Filesystem: { writeFile: async o => { calls.push(['write', o]); return { uri: 'file:///cache/' + o.path }; } },
        Share: { share: async o => { calls.push(['share', o]); if (shareMode === 'cancel') throw new Error('Share canceled'); if (shareMode === 'fail') throw new Error('boom'); } },
        App: { addListener: (name, fn) => { calls.push(['listen', name]); back = fn; }, exitApp: () => calls.push(['exit']) },
        Updater: { addListener() {}, check: async () => ({}) },
      },
    };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL_ + '#card_jack_of_hearts_lexi_campbell_gold');
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  await page.locator('#card-visit').click();
  await page.locator('#card-close').click();

  await page.locator('#settings-open').click();
  await page.locator('#export').click();
  await page.waitForFunction(() => calls.some(c => c[0] === 'share'));
  const calls = await page.evaluate(() => window.calls);
  const write = calls.find(c => c[0] === 'write')[1];
  assert.match(write.path, /^leonida-progress-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(write.directory, 'CACHE');
  assert.deepEqual(JSON.parse(write.data).visited, ['card_jack_of_hearts_lexi_campbell_gold']);
  assert.deepEqual(calls.find(c => c[0] === 'share')[1].files, ['file:///cache/' + write.path]);

  await page.evaluate(() => { shareMode = 'cancel'; });
  await page.locator('#export').click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#toast.show').count(), 0, 'cancelling the share sheet is silent');
  await page.evaluate(() => { shareMode = 'fail'; });
  await page.locator('#export').click();
  await page.waitForFunction(() => /export progress/.test(document.getElementById('toast').textContent));

  await page.evaluate(() => fireBack());
  assert.equal(await page.locator('#settings').evaluate(d => d.open), false, 'back closes settings first');
  await page.locator('#panel-toggle').click();
  await page.evaluate(() => { location.hash = '#card_jack_of_hearts_lexi_campbell_gold'; });
  await page.locator('#card').waitFor();
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0);
  await page.locator('#photo-zoom').click();
  assert.equal(await page.locator('#viewer').evaluate(d => d.open), true);
  await page.evaluate(() => fireBack());
  await page.waitForFunction(() => !document.getElementById('viewer').open);
  assert.equal(await page.locator('#card').isVisible(), true, 'back closes the photo first');
  await page.evaluate(() => fireBack());
  await page.locator('#card').waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(await page.locator('#panel').evaluate(p => p.classList.contains('open')), true);
  await page.evaluate(() => fireBack());
  assert.equal(await page.locator('#panel').evaluate(p => p.classList.contains('open')), false, 'then the panel');
  assert.equal((await page.evaluate(() => window.calls)).some(c => c[0] === 'exit'), false);
  await page.evaluate(() => fireBack());
  assert.equal((await page.evaluate(() => window.calls)).some(c => c[0] === 'exit'), true, 'then exits');
  assert.deepEqual(errors, []);
  await ctx.close();
});

async function openShell(check, install = 'ok') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(([check, install]) => {
    window.installs = 0;
    window.checks = 0;
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        App: { addListener() {} },
        Updater: {
          addListener(name, fn) { if (name === 'downloading') window.startDownload = version => fn({ version }); },
          check: () => new Promise((resolve, reject) => { checks++; window.finishCheck = (result = check) => (result === 'fail' ? reject(new Error('offline')) : resolve(result)); }),
          install: async () => { installs++; if (install === 'fail') throw new Error('boom'); },
        },
      },
    };
  }, [check, install]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL_);
  await page.waitForSelector('body.ready');
  return { ctx, page, errors };
}

test('android update: asks once the download is ready, Cancel installs nothing, Update installs, failure is reported', async () => {
  for (const [button, install, expected] of [['cancel', 'ok', 0], ['ok', 'ok', 1], ['ok', 'fail', 1]]) {
    const { ctx, page, errors } = await openShell({ version: '1.2.3' }, install);
    assert.equal(await page.locator('#confirm').isVisible(), false, 'silent while downloading');
    await page.evaluate(() => finishCheck());
    await page.locator('#confirm').waitFor();
    assert.equal(await page.locator('#confirm-title').textContent(), 'Update to version 1.2.3?');
    assert.equal(await page.evaluate(() => document.querySelector('#confirm').scrollWidth <= document.querySelector('#confirm').clientWidth), true);
    if (shots) await page.screenshot({ path: `${shots}/mobile-update.png` });
    await page.locator(`#confirm button[value="${button}"]`).click();
    if (install === 'fail') await page.waitForFunction(() => /install the update/.test(document.getElementById('toast').textContent));
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => installs), expected);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('android update: no update and failed checks stay silent, an open question is never overwritten', async () => {
  for (const result of [{}, 'fail']) {
    const { ctx, page, errors } = await openShell(result);
    await page.evaluate(() => finishCheck());
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#confirm').isVisible(), false);
    assert.equal(await page.locator('#toast.show').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  const { ctx, page, errors } = await openShell({ version: '1.2.3' });
  await page.evaluate(() => { location.hash = '#card_jack_of_hearts_lexi_campbell_gold'; });
  await page.locator('#card-visit').click();
  await page.locator('#card-close').click();
  await page.locator('#settings-open').click();
  await page.locator('#reset').click();
  await page.evaluate(() => finishCheck());
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#confirm-title').textContent(), 'Clear progress?');
  await page.locator('#confirm button[value="cancel"]').click();
  await page.waitForFunction(() => /1\.2\.3/.test(document.getElementById('confirm-title').textContent) && document.getElementById('confirm').open);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('gtacompanion.visited.v1')).length), 1, 'progress is kept');
  assert.equal(await page.evaluate(() => installs), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('android settings: the update button reports every state, never runs two checks at once, and is absent on the web', async () => {
  const web = await open({ width: 390, height: 844 }, '', null);
  await web.page.locator('#settings-open').click();
  assert.equal(await web.page.locator('#updates').isVisible(), false);
  await web.ctx.close();

  const { ctx, page, errors } = await openShell({});
  const status = () => page.locator('#update-status').textContent();
  const settled = text => page.waitForFunction(text => document.getElementById('update-status').textContent === text, text);
  const checks = () => page.evaluate(() => window.checks);
  await page.locator('#settings-open').click();
  assert.equal(await status(), 'Checking for updates...', 'the check at start is visible here');
  await page.locator('#update-check').click();
  assert.equal(await checks(), 1, 'joins the check that already runs');
  await page.evaluate(() => finishCheck());
  await settled('You have the latest version.');

  await page.locator('#update-check').click();
  assert.equal(await checks(), 2);
  assert.equal(await status(), 'Checking for updates...');
  await page.evaluate(() => finishCheck('fail'));
  await settled("Couldn't get the update. Check your connection and try again.");

  await page.locator('#update-check').press('Enter');
  await page.evaluate(() => startDownload('1.2.3'));
  assert.match(await status(), /^Downloading version 1\.2\.3\. This needs Wi-Fi/);
  await page.locator('#update-check').click();
  assert.equal(await checks(), 3);
  assert.match(await status(), /^Downloading/, 'another tap keeps the download status');
  if (shots) await page.locator('#updates').scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${shots}/settings-update.png` }));
  await page.evaluate(() => finishCheck({ version: '1.2.3' }));
  await page.locator('#confirm').waitFor();
  await page.locator('#confirm button[value="cancel"]').click();
  assert.equal(await status(), 'Version 1.2.3 is ready to install.');
  assert.equal(await page.evaluate(() => installs), 0);

  await page.locator('#update-check').click();
  await page.evaluate(() => finishCheck({ version: '1.2.3' }));
  await page.locator('#confirm button[value="ok"]').click();
  await page.waitForFunction(() => installs === 1);
  assert.equal(await page.locator('#settings .sheet-scroll').evaluate(e => e.scrollWidth <= e.clientWidth), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('English by default; settings switch the language, keep it after reload, and hold the credits', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#card_jack_of_hearts_lexi_campbell_gold', null);
  await page.locator('#card').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  assert.equal(await page.locator('#card-title').textContent(), 'Lexi Campbell - Gold');
  assert.match(await page.locator('#card-visit').textContent(), /Mark as collected/);
  assert.equal(await page.locator('#q').getAttribute('placeholder'), 'Search places or addresses');
  assert.match(await page.locator('.overall-count').textContent(), /^0 of [\d,]+ completed$/);
  assert.equal(await page.locator('details.group[data-group="locations"] .group-name').textContent(), 'Locations');
  assert.equal(await page.locator('#categories li[data-cat="hotels"] .cat-name').textContent(), 'Hotels');
  assert.equal(await page.locator('.leaflet-control-attribution').count(), 0, 'no source credits over the map');
  assert.equal(await page.locator('#settings').evaluate(d => d.open), false);

  await page.locator('#settings-open').click();
  await page.locator('#settings[open]').waitFor();
  assert.equal(await page.locator('input[name="lang"][value="en"]').isChecked(), true);
  assert.match(await page.locator('#settings').textContent(), /gtadb\.org[\s\S]*CC BY 4\.0[\s\S]*GTAVIMap/);
  assert.equal(await page.locator('#settings a[href="https://creativecommons.org/licenses/by/4.0/"]').count(), 1);
  if (shots) await page.screenshot({ path: `${shots}/settings-en.png` });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#settings').evaluate(d => d.open), false, 'Escape closes settings');
  assert.equal(await page.locator('#card').isVisible(), true, 'Escape on settings leaves the card open');

  await page.locator('#settings-open').click();
  await Promise.all([page.waitForEvent('load'), page.locator('label:has(input[value="pl"])').click()]);
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'pl');
  assert.equal(await page.locator('#card-title').textContent(), 'Lexi Campbell - Złoty');
  assert.equal(await page.locator('#q').getAttribute('placeholder'), 'Szukaj miejsca lub adresu');
  assert.equal(await page.locator('details.group[data-group="locations"] .group-name').textContent(), 'Miejsca');

  await page.reload();
  await page.waitForSelector('body.ready');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'pl', 'language survives reload');
  await page.evaluate(() => localStorage.setItem('gtacompanion.lang.v1', '<img src=x onerror=window.pwned=1>'));
  await page.reload();
  await page.waitForSelector('body.ready');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en', 'unknown stored language falls back to English');
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile settings open as a bottom sheet that fits the screen', async () => {
  const { ctx, page, errors } = await open({ width: 390, height: 844 }, '', null);
  await page.locator('#settings-open').click();
  await page.locator('#settings[open]').waitFor();
  await page.locator('#settings').evaluate(d => Promise.all(d.getAnimations().map(a => a.finished)));
  const box = await page.locator('#settings').boundingBox();
  assert.ok(Math.abs(box.y + box.height - 844) < 2 && box.width >= 389, JSON.stringify(box));
  assert.equal(await page.locator('#export').isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (shots) await page.screenshot({ path: `${shots}/mobile-settings.png` });
  await page.locator('#settings-close').click();
  assert.equal(await page.locator('#settings').evaluate(d => d.open), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('glass: each surface gets its own edge lens sized to it; reduced transparency falls back to solid', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#card_jack_of_hearts_lexi_campbell_gold', null);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }] });
  await page.locator('#card').waitFor();
  await page.waitForFunction(() => document.getElementById(document.getElementById('card').dataset.lens)?.dataset.size);
  const info = await page.evaluate(() => [...document.querySelectorAll('[data-lens]')].filter(e => e.offsetWidth).map(e => {
    const f = document.getElementById(e.dataset.lens);
    return { id: e.id || e.className, bf: getComputedStyle(e).backdropFilter, size: f.dataset.size, real: `${Math.round(e.offsetWidth)}x${Math.round(e.offsetHeight)}`, href: f.querySelector('feImage').getAttribute('href')?.slice(0, 22), scale: f.querySelector('feDisplacementMap').getAttribute('scale') };
  }));
  assert.ok(info.length >= 4, JSON.stringify(info));
  assert.equal(new Set(info.map(i => i.bf)).size, info.length, 'every surface has its own filter');
  for (const i of info) {
    assert.match(i.bf, /blur\(\d+px\) url\("#lens-\d+"\)$/, i.id);
    assert.equal(i.size, i.real, `${i.id} lens matches its box`);
    assert.equal(i.href, 'data:image/png;base64,', i.id);
    assert.ok(Number(i.scale) > 0, i.id);
  }
  await page.evaluate(() => { document.getElementById('card').style.width = '300px'; });
  await page.waitForFunction(() => document.getElementById(document.getElementById('card').dataset.lens).dataset.size.startsWith('300x'));
  if (shots) await page.screenshot({ path: `${shots}/glass.png` });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  assert.equal(await page.locator('#panel').evaluate(e => getComputedStyle(e).backdropFilter), 'none');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop panel hides and returns by mouse, keyboard and "/", keeps focus and survives reload', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '', null);
  const box = () => page.locator('#panel').evaluate(p => { const r = p.getBoundingClientRect(); return { right: r.right, visibility: getComputedStyle(p).visibility }; });
  const focused = () => page.evaluate(() => document.activeElement.id);
  const hiddenNow = () => page.waitForFunction(() => { const p = document.getElementById('panel'); return p.getBoundingClientRect().right <= 0 && getComputedStyle(p).visibility === 'hidden'; });
  const shownNow = () => page.waitForFunction(() => document.getElementById('panel').getBoundingClientRect().left === 14);
  assert.equal(await page.locator('#panel-show').isVisible(), false);
  await page.locator('#panel-hide').click();
  await hiddenNow();
  assert.equal(await focused(), 'panel-show');
  if (shots) await page.screenshot({ path: `${shots}/panel-hidden.png` });
  await page.reload();
  await page.waitForSelector('body.ready');
  await hiddenNow();
  await page.locator('#panel-show').press('Enter');
  await shownNow();
  assert.equal(await focused(), 'panel-hide');
  assert.equal(await page.locator('#panel-show').isVisible(), false);
  await page.locator('#panel-hide').press('Enter');
  await hiddenNow();
  await page.keyboard.press('/');
  await shownNow();
  assert.equal(await focused(), 'q');
  assert.equal((await box()).visibility, 'visible');
  await page.locator('#panel-hide').click();
  await hiddenNow();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('panel')).visibility === 'visible');
  assert.equal(await page.locator('#panel-show').isVisible(), false);
  assert.equal(await page.locator('#panel-hide').isVisible(), false);
  const sheetOpen = () => page.locator('#panel').evaluate(p => p.classList.contains('open'));
  const before = await sheetOpen();
  await page.locator('#panel-toggle').click();
  assert.equal(await sheetOpen(), !before, 'the phone sheet still works');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('panning redraws paste cached icons instead of blurring a shadow for each marker', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '', null);
  await page.evaluate(() => {
    window.blurs = 0;
    window.pastes = 0;
    const blur = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'shadowBlur');
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'shadowBlur', { ...blur, set(v) { blurs++; blur.set.call(this, v); } });
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...a) { pastes++; return draw.apply(this, a); };
  });
  await page.mouse.move(1000, 600);
  await page.mouse.down();
  await page.mouse.move(700, 400, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => pastes > 1000);
  const { blurs, pastes } = await page.evaluate(() => ({ blurs, pastes }));
  assert.ok(blurs < pastes / 10, JSON.stringify({ blurs, pastes }));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile sheet follows the finger: drag up opens, drag down closes, tap toggles, buttons do not drag', async () => {
  const { ctx, page, errors } = await open({ width: 390, height: 844 }, '', null);
  const panel = page.locator('#panel');
  const isOpen = () => panel.evaluate(p => p.classList.contains('open'));
  const settle = () => panel.evaluate(p => Promise.all(p.getAnimations().map(a => a.finished)));
  const grab = async () => { const b = await page.locator('.panel-head').boundingBox(); return { x: b.x + 120, y: b.y + 20 }; };
  let g = await grab();
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(g.x, g.y - i * 12);
  const mid = await panel.evaluate(p => p.style.transform);
  assert.match(mid, /^translateY\(\d+(\.\d+)?px\)$/, 'sheet tracks the finger while dragging');
  assert.equal(await panel.evaluate(p => p.classList.contains('dragging')), true);
  for (let i = 11; i <= 30; i++) await page.mouse.move(g.x, g.y - i * 12);
  await page.mouse.up();
  assert.equal(await isOpen(), true, 'drag up opens');
  assert.equal(await panel.evaluate(p => p.style.transform), '', 'inline transform is cleared after release');
  assert.equal(await page.locator('#panel-toggle').getAttribute('aria-expanded'), 'true');
  await settle();
  assert.equal(await page.locator('#categories').isVisible(), true);

  g = await grab();
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(g.x, g.y + i * 14);
  await page.mouse.up();
  assert.equal(await isOpen(), false, 'drag down closes');
  await settle();

  const gap = await page.evaluate(() => innerHeight - document.querySelector('#panel .search').getBoundingClientRect().bottom);
  assert.ok(gap >= 16 && gap <= 26, `closed sheet ends just under the search field: ${gap}px left`);

  g = await grab();
  await page.mouse.click(g.x, g.y);
  assert.equal(await isOpen(), true, 'tap on the handle toggles');
  await page.locator('#settings-open').click();
  assert.equal(await isOpen(), true, 'pressing a header button does not toggle the sheet');
  assert.equal(await page.locator('#settings').evaluate(d => d.open), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('reduced motion: card and dialogs close instantly, nothing animates', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await ctx.addInitScript(() => localStorage.setItem('gtacompanion.lang.v1', 'en'));
  const page = await ctx.newPage();
  await page.goto(URL_ + '#door_scrumpys_orchard_garage');
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#card').isHidden(), true, 'hidden at once');
  await page.locator('#settings-open').click();
  assert.equal(await page.locator('#settings').evaluate(d => d.getAnimations().length), 0);
  await ctx.close();
});

const viewerState = page => page.evaluate(() => {
  const d = document.getElementById('viewer'), img = document.getElementById('viewer-img');
  const m = new DOMMatrix(getComputedStyle(img).transform);
  return { open: d.open, src: img.src, alt: img.alt, s: m.a, x: m.e, y: m.f, w: img.offsetWidth, h: img.offsetHeight };
});
const settled = page => page.locator('#viewer-img').evaluate(i => Promise.all(i.getAnimations().map(a => a.finished.catch(() => {}))));

test('photo viewer: opens from the card, wheel and double-click zoom stay in bounds, Escape closes only the viewer', async () => {
  const { ctx, page, errors } = await open({ width: 1440, height: 900 }, '#card_jack_of_hearts_lexi_campbell_gold', null);
  await page.locator('#card').waitFor();
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0);
  assert.equal(await page.locator('#photo-zoom').getAttribute('aria-label'), 'Enlarge photo');
  await page.locator('#card-img').click();
  let v = await viewerState(page);
  assert.equal(v.open, true);
  assert.ok(v.src.endsWith('/media/shots/card_jack_of_hearts_lexi_campbell_gold.webp') || v.src.includes('/media/shots/'), v.src);
  assert.match(v.alt, /Lexi Campbell/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer', 'focus moves into the viewer');
  await settled(page);
  assert.ok(Math.abs(v.w - 1440) < 2 || Math.abs(v.h - 900) < 2, 'image fills the screen on one axis');

  await page.mouse.move(300, 200);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -400);
  v = await viewerState(page);
  assert.equal(v.s, 6, 'wheel zoom stops at the maximum');
  assert.ok(Math.abs(v.x) <= (v.w * v.s - 1440) / 2 + 0.5 && Math.abs(v.y) <= (v.h * v.s - 900) / 2 + 0.5, 'image never leaves the screen');
  assert.ok(v.x > 0 && v.y > 0, 'zoom is anchored at the pointer (top-left quadrant)');
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 400);
  v = await viewerState(page);
  assert.deepEqual([v.s, Math.abs(v.x), Math.abs(v.y)], [1, 0, 0], 'zooming out recentres');

  await page.mouse.dblclick(720, 450);
  await settled(page);
  assert.ok((await viewerState(page)).s > 2, 'double-click zooms in');
  await page.mouse.dblclick(720, 450);
  await settled(page);
  assert.equal((await viewerState(page)).s, 1, 'second double-click resets');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('viewer').open);
  assert.equal(await page.locator('#card').isVisible(), true, 'card stays open');
  await page.locator('#photo-zoom').click();
  await page.locator('#viewer-close').click();
  await page.waitForFunction(() => !document.getElementById('viewer').open);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'photo-zoom', 'focus returns to the button that opened it');
  await page.locator('#photo-zoom').click();
  await settled(page);
  await page.mouse.click(720, 450);
  await page.waitForTimeout(400);
  assert.equal((await viewerState(page)).open, true, 'a single click on the photo keeps it open');
  await page.mouse.click(720, 12);
  await page.waitForFunction(() => !document.getElementById('viewer').open);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('photo viewer on a phone: pinch zooms, pan is clamped, swipe down closes; no photo means no zoom button', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => localStorage.setItem('gtacompanion.lang.v1', 'pl'));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL_ + '#card_jack_of_hearts_lexi_campbell_gold');
  await page.waitForSelector('body.ready');
  await page.locator('#card').waitFor();
  await page.waitForFunction(() => document.getElementById('card-img').naturalWidth > 0);
  assert.equal(await page.locator('#photo-zoom').getAttribute('aria-label'), 'Powiększ zdjęcie');
  await page.locator('#photo-zoom').tap();
  await settled(page);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [[170, 422], [220, 422]]);
  for (let i = 1; i <= 10; i++) await touch('touchMove', [[170 - i * 10, 422], [220 + i * 10, 422]]);
  let v = await viewerState(page);
  assert.ok(v.s > 4.5 && v.s < 5.5, `pinch follows the fingers (50px apart to 250px): ${v.s}`);
  await touch('touchEnd', []);
  await settled(page);
  for (let i = 0; i < 3; i++) {
    await touch('touchStart', [[100, 400]]);
    for (let k = 1; k <= 8; k++) await touch('touchMove', [[100 + k * 60, 400 + k * 60]]);
    await touch('touchEnd', []);
  }
  await settled(page);
  v = await viewerState(page);
  assert.ok(Math.abs(v.x) <= (v.w * v.s - 390) / 2 + 0.5, `horizontal pan clamped: ${v.x}`);
  assert.ok(Math.abs(v.y) <= Math.max(0, (v.h * v.s - 844) / 2) + 0.5, `vertical pan clamped: ${v.y}`);
  await touch('touchStart', [[195, 420]]); await touch('touchEnd', []);
  await touch('touchStart', [[195, 420]]); await touch('touchEnd', []);
  await settled(page);
  assert.equal((await viewerState(page)).s, 1, 'double tap resets');
  await touch('touchStart', [[195, 420]]);
  for (let k = 1; k <= 10; k++) await touch('touchMove', [[195, 420 + k * 20]]);
  assert.ok((await viewerState(page)).y > 150, 'photo follows the swipe');
  await touch('touchEnd', []);
  await page.waitForFunction(() => !document.getElementById('viewer').open);
  assert.equal(await page.locator('#card').isVisible(), true);

  await page.evaluate(() => { location.hash = '#door_scrumpys_orchard_garage'; });
  await page.waitForFunction(() => document.getElementById('card-title').textContent.includes('Scrumpy'));
  assert.equal(await page.locator('#photo-zoom').isVisible(), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});
