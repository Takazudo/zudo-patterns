import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readDates, renderDates } from '../lib/gen/dates.mjs';
import { createClosureHasher } from '../lib/pattern-revisions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('dates: a known pattern keeps its date, a new one gets today, a removed one goes', () => {
  const first = renderDates(['b', 'gone'], new Map([['b', '2026-01-02'], ['gone', '2026-01-01']]), '2026-05-05');
  const second = renderDates(['b', 'a'], readDates(first), '2026-06-06');
  assert.deepEqual([...readDates(second)], [['a', '2026-06-06'], ['b', '2026-01-02']]);
  assert.equal(renderDates(['b', 'a'], readDates(second), '2027-01-01'), second);
});

test('revisions: a hash follows helpers, shaders and SDK drawing subpaths, not the SDK entry', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'revisions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  };
  mkdirSync(path.join(dir, 'packages/sdk'), { recursive: true });
  cpSync(path.join(root, 'packages/sdk/package.json'), path.join(dir, 'packages/sdk/package.json'));
  write('packages/sdk/src/index.ts', "export * from './noise.js';");
  write('packages/sdk/src/noise.ts', 'one');
  write('packages/sdk/src/setup.ts', "import { x } from './index.js';");
  write('packages/sdk/src/gpu-parity.ts', "export * from './gpu-parity-hash.js';");
  write('packages/sdk/src/gpu-parity-hash.ts', 'one');
  write('p/a.ts', [
    "import type { P } from '@takazudo/zudo-patterns-sdk';",
    "import { s } from '@takazudo/zudo-patterns-sdk/setup';",
    "import { h } from '@takazudo/zudo-patterns-sdk/gpu-parity';",
    "import { b } from './b.js';",
    "const load = () => import('./a.frag?raw');",
  ].join('\n'));
  write('p/b.ts', 'one');
  write('p/a.frag', 'one');

  const hash = async () => (await createClosureHasher(dir))(path.join(dir, 'p/a.ts'));
  let last = await hash();
  assert.equal(await hash(), last);
  for (const file of ['p/b.ts', 'p/a.frag', 'packages/sdk/src/gpu-parity-hash.ts', 'packages/sdk/src/setup.ts']) {
    write(file, '// two');
    const next = await hash();
    assert.notEqual(next, last, `${file} must change the revision`);
    last = next;
  }
  write('packages/sdk/src/noise.ts', 'two');
  assert.equal(await hash(), last);
});
