import { cp, rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const out = new URL('www/', root);
await rm(out, { recursive: true, force: true });
for (const path of ['index.html', 'app.js', 'data.js', 'progress.js', 'i18n.js', 'glass.js', 'viewer.js', 'save.js', 'style.css', 'vendor', 'data', 'media', 'tiles']) {
  await cp(new URL(path, root), new URL(path, out), { recursive: true });
}
