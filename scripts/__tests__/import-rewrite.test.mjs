import assert from 'node:assert/strict';
import test from 'node:test';
import {
  replaceOnce,
  rewriteFile,
  rewriteImports,
  rewriteIssueNumbers,
  rewritePaths,
} from '../lib/import-rewrite.mjs';

test('issue numbers change in comments, not in strings, templates or colours', () => {
  const source = [
    "// see #4364 and (#2095), not #123456 or #1234ab",
    "const colour = '#1234'; // was #3468",
    'const text = `// #4364 ${1 /* #2185 */} // #4364`;',
    '/** Doc #3592/#3656. */',
    'const url = "https://example.com/#4364";',
    '',
  ].join('\n');
  assert.equal(
    rewriteIssueNumbers(source, 'a.ts'),
    [
      "// see pgen#4364 and (pgen#2095), not #123456 or #1234ab",
      "const colour = '#1234'; // was pgen#3468",
      'const text = `// #4364 ${1 /* pgen#2185 */} // #4364`;',
      '/** Doc pgen#3592/pgen#3656. */',
      'const url = "https://example.com/#4364";',
      '',
    ].join('\n'),
  );
});

test('issue numbers change in shader comments', () => {
  assert.equal(
    rewriteIssueNumbers('#version 300 es\nfloat a; // #2521\n/* #2522 */', 'a.frag'),
    '#version 300 es\nfloat a; // pgen#2521\n/* pgen#2522 */',
  );
});

test('a second rewrite changes nothing', () => {
  const once = rewriteFile(
    "import { getParam } from '@takazudo/pattern-gen-core'; // #2095 packages/generators/src/_setup.ts\n",
    'a.ts',
  );
  assert.equal(rewriteFile(once, 'a.ts'), once);
});

test('imports go to the SDK and its subpaths', () => {
  assert.equal(
    rewriteImports(
      "import type { PatternGenerator } from '@takazudo/pattern-gen-core';\n" +
        "import { setupPatternColors } from '../_setup.js';\n" +
        "import { hash21 } from '../../_gpu-parity-hash.js';\n",
    ),
    "import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';\n" +
      "import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';\n" +
      "import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';\n",
  );
});

test('a core symbol of the patterns package gets its own import', () => {
  assert.equal(
    rewriteImports(
      "import {\n  createRandom,\n  PATTERN_NAMES,\n  type ParamDef,\n} from '@takazudo/pattern-gen-core';",
      new Map([['PATTERN_NAMES', '../names.js']]),
    ),
    "import { createRandom, type ParamDef } from '@takazudo/zudo-patterns-sdk';\n" +
      "import { PATTERN_NAMES } from '../names.js';",
  );
});

test('paths of moved files are rewritten', () => {
  assert.equal(
    rewritePaths('packages/generators/src/_illustration.ts packages/core/src/noise.ts packages/generators/src/patterns/a.ts'),
    'packages/sdk/src/illustration.ts packages/sdk/src/noise.ts packages/patterns/src/patterns/a.ts',
  );
});

test('an edit stops when its text is missing or repeated', () => {
  assert.equal(replaceOnce('a b', 'b', 'c', 'x'), 'a c');
  assert.throws(() => replaceOnce('a', 'b', 'c', 'x'), /found it 0 times/);
  assert.throws(() => replaceOnce('b b', 'b', 'c', 'x'), /found it 2 times/);
});
