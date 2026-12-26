import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import baseline from '../pattern-date-baseline.json' with { type: 'json' };
import { collectDates, renderLedger, tokyoDay } from '../lib/gen/dates.mjs';
import { createClosureHasher } from '../lib/pattern-revisions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('dates: freeze the reviewed evidence independently from new registrations', () => {
  assert.equal(createHash('sha256').update(JSON.stringify(baseline)).digest('hex'),
    '31e5d27272ed3c3dadfe42dbf6d52cc38b6271d28f9793088d6827e4cdab6a1b');
  const ids = baseline.flatMap(({ ids }) => ids);
  assert.equal(new Set(ids).size, 3854);
  assert.equal(baseline.filter((row) => row.updatedDate === null).flatMap((row) => row.ids).length, 2924);
});

test('dates: keep known days, add in Tokyo, drop removed IDs and round trip', () => {
  const today = tokyoDay(new Date('2026-05-04T15:00:00Z'));
  assert.equal(today, '2026-05-05');
  const ledger = { legacy: { 'solid-color': ['2026-03-30', null] }, registered: {} };
  const first = collectDates(['solid-color', 'gone'], ledger, today);
  const second = collectDates(['solid-color', 'a'], JSON.parse(renderLedger(first, ledger.legacy)), '2026-06-06');
  assert.deepEqual([...second], [
    ['a', { createdDate: '2026-06-06', updatedDate: '2026-06-06' }],
    ['solid-color', { createdDate: '2026-03-30', updatedDate: null }],
  ]);
  assert.deepEqual(collectDates(['a', 'solid-color'], JSON.parse(renderLedger(second, ledger.legacy)), '2027-01-01'), second);
});

test('dates: only a new source ID can initialize a missing row', () => {
  const ledger = { legacy: {}, registered: {} };
  const previous = new Set(['later-addition']);
  const collect = (id) => collectDates([id], ledger, '2027-01-01', previous);
  for (const id of ['solid-color', 'advent-door-houses', 'later-addition']) {
    assert.throws(() => collect(id), /Missing dates for known pattern/);
  }
  assert.deepEqual(collect('new-id').get('new-id'), { createdDate: '2027-01-01', updatedDate: '2027-01-01' });
  assert.deepEqual(ledger, { legacy: {}, registered: {} });
});

test('dates: reject ineligible legacy IDs, changed adoption days and lost updates', () => {
  const check = (id, group, pair) => collectDates([id], {
    legacy: {}, registered: {}, [group]: { [id]: pair },
  }, '2027-01-01');
  for (const id of ['new-id', 'advent-door-houses']) {
    assert.throws(() => check(id, 'legacy', ['2026-12-27', null]), /Ineligible legacy ID/);
  }
  assert.throws(() => check('solid-color', 'legacy', ['2026-03-31', null]), /adoption evidence/);
  assert.throws(() => check('solid-color', 'registered', ['2026-03-30', '2026-03-30']), /adoption evidence/);
  assert.throws(() => check('advent-door-houses', 'registered', ['2026-12-26', '2026-12-27']), /adoption evidence/);
  for (const day of [null, '2026-12-25']) {
    assert.throws(() => check('swiss-cross', 'legacy', ['2026-06-09', day]), /adoption evidence/);
  }
  assert.equal(check('swiss-cross', 'legacy', ['2026-06-09', '2027-01-01']).get('swiss-cross').updatedDate, '2027-01-01');
});

test('dates: reject future creation and update days until Tokyo midnight', () => {
  const before = tokyoDay(new Date('2024-02-28T14:59:59.999Z'));
  const after = tokyoDay(new Date('2024-02-28T15:00:00Z'));
  for (const created of ['2024-02-28', '2024-02-29']) {
    const ledger = { legacy: {}, registered: { a: [created, '2024-02-29'] } };
    assert.throws(() => collectDates(['a'], ledger, before), /Invalid dates/);
    assert.equal(collectDates(['a'], ledger, after).get('a').updatedDate, '2024-02-29');
  }
  assert.throws(() => collectDates(['solid-color'], {
    legacy: { 'solid-color': ['2026-03-30', '2099-01-01'] }, registered: {},
  }, '2026-12-27'), /Invalid dates/);
});

test('dates: reject invalid or reversed days and unknown days on new patterns', () => {
  for (const pair of [[null, null], ['2026-01-02', null], ['2026-01-02', '2026-01-01'],
    ['2026-02-29', '2026-03-01'], ['2024-2-01', '2026-04-31'], ['2026-01-01'], null]) {
    assert.throws(() => collectDates(['a'], { legacy: {}, registered: { a: pair } }, '2026-12-27'), /Invalid dates for a/);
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
