import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkCenterRoots } from '../lint-granularity-center-root.mjs';

test('reports a missing helper, file and uniform', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'center-root-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = {
    'grid-ok.ts': 'centeredGridOrigin(',
    'grid-bad.ts': '',
    'twin-ok.ts': 'centeredCoord(',
    'twin-ok.frag': 'uniform float u_baseCell;',
    'twin-bad.ts': 'centeredCoord(',
    'twin-bad.frag': 'uniform float u_cell;',
  };
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), content);

  const failures = checkCenterRoots(
    { 'FIX-GRID': ['grid-ok', 'grid-bad'], 'FIX-CPU-NOISE': ['absent'], 'FIX-GPU-TWIN': ['twin-ok', 'twin-bad'] },
    pathToFileURL(`${dir}/`),
  );
  assert.deepEqual(failures.map((line) => line.split(':')[0]), ['grid-bad', 'absent', 'twin-bad']);
});
