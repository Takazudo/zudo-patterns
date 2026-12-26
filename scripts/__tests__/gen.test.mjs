import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectDates, renderLedger, tokyoDay } from '../lib/gen/dates.mjs';
import { createClosureHasher } from '../lib/pattern-revisions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('dates: keep known days, add in Tokyo, drop removed IDs and round trip', () => {
  const today = tokyoDay(new Date('2026-05-04T15:00:00Z'));
  assert.equal(today, '2026-05-05');
  const ledger = { legacy: { b: ['2024-02-29', null], unknown: [null, null] }, registered: {} };
  const first = collectDates(['b', 'unknown', 'gone'], ledger, today);
  const second = collectDates(['b', 'a'], JSON.parse(renderLedger(first, ledger.legacy)), '2026-06-06');
  assert.deepEqual([...second], [
    ['a', { createdDate: '2026-06-06', updatedDate: '2026-06-06' }],
    ['b', { createdDate: '2024-02-29', updatedDate: null }],
  ]);
  assert.deepEqual(collectDates(['a', 'b'], JSON.parse(renderLedger(second, ledger.legacy)), '2027-01-01'), second);
});

test('dates: reject invalid or reversed days and unknown days on new patterns', () => {
  for (const pair of [[null, null], ['2026-01-02', null], ['2026-01-02', '2026-01-01'],
    ['2026-02-29', '2026-03-01'], ['2024-2-01', '2026-04-31'], ['2026-01-01'], null]) {
    assert.throws(() => collectDates(['a'], { legacy: {}, registered: { a: pair } }), /Invalid dates for a/);
  }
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
