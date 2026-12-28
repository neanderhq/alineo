import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('no closing animation is named after another animation', async () => {
  const files = ['../components/motion/motion.css', '../components/shell/standard.css', '../app/globals.css'];
  const styles = await Promise.all(files.map(file => readFile(new URL(file, import.meta.url), 'utf8')));
  const names = [...styles.join('\n').matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name);
  const closing = names.filter(name => name.endsWith('-out'));
  assert.ok(closing.length > 0, 'The styles have closing animations');
  // Radix takes the cancelled opening for the end of the closing when one name contains the other.
  const clashes = closing.flatMap(name => names.filter(other => other !== name && name.includes(other)).map(other => `${name} contains ${other}`));
  assert.deepEqual(clashes, []);
});
