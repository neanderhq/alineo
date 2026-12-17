import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { galleryNames } from '../scripts/gallery.mjs';

test('gallery command captures every manifest PNG in editorial order', async () => {
  const manifest = await readFile(new URL('../.neander/template.yaml', import.meta.url), 'utf8');
  const manifestNames = [...manifest.matchAll(/^(?:thumbnail: |  - )(\.neander\/[^\n]+\.png)$/gm)]
    .map(([, name]) => name);
  assert.deepEqual(manifestNames, galleryNames.map(name => `.neander/screenshots/${name}.png`));
  assert.deepEqual(galleryNames, ['cover', 'check-in-queue', 'saved-report-view', 'batch-check-ins']);
  assert.match(manifest, /^id: alineo$/m);
  const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.gallery, 'node scripts/gallery.mjs');
});
