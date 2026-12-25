#!/usr/bin/env node
/**
 * Seeded-violation self-test for scripts/lint-param-keysets.mjs (pgen#3596).
 *
 * Proves the lint has teeth: writes synthetic pattern-shaped fixture files
 * into a scratch temp directory (OUTSIDE the repo tree — never committed,
 * always cleaned up), points the lint's Rule 1 file-scanning entry point at
 * that directory, and asserts each of the three escapes named in the
 * adversarial review is reported with a `file:line`.
 *
 * Rule 2 (pgen#3656) gets a fixture with the retired identifiers, which must be
 * reported with file:line, and a clean one.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runRule1,
  checkAntiRegrowth,
} from '../lint-param-keysets.mjs';

let PASS = 0;
let FAIL = 0;

function check(desc, cond) {
  if (cond) {
    console.log(`PASS: ${desc}`);
    PASS++;
  } else {
    console.log(`FAIL: ${desc}`);
    FAIL++;
  }
}

function findViolation(violations, file, predicate) {
  return violations.find((v) => v.file === file && predicate(v));
}

// ---------------------------------------------------------------------------
// Rule 1 — seeded fixtures on disk, scanned via the real runRule1() entry point
// ---------------------------------------------------------------------------

const scratchDir = mkdtempSync(join(tmpdir(), 'lint-param-keysets-selftest-'));

try {
  // Escape 1: bare 3-arg call (missing getStaticParamKeys(paramDefs)) on a
  // pattern whose paramDefs has a motion-offset-shaped slider (symmetric
  // range, default 0) — the exact condition under which the omission
  // silently re-randomizes it.
  const threeArgFile = join(scratchDir, 'fixture-3arg-motion-offset.ts');
  writeFileSync(
    threeArgFile,
    `import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { type: 'slider', key: 'size', label: 'Size', min: 10, max: 100, step: 1, defaultValue: 50 },
  // Motion-offset carrier: symmetric range, default 0.
  { type: 'slider', key: 'phase', label: 'Phase', min: -3.14, max: 3.14, step: 0.01, defaultValue: 0 },
];

export const fixture = {
  name: 'fixture-3arg-motion-offset',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  // Escape 1b: same 3-arg + motion-offset bug, but the motion-offset slider's
  // literal has `type: 'slider'` NOT as its first property (`{ key: …, label: …,
  // type: 'slider', … }`). The original detection anchored on `{ type:` and
  // silently missed this ordering — the real bugs ordered-bayer-dither (`bias`)
  // and diagonal-line-screen (`dutyBias`) were exactly this shape.
  const threeArgTypeNotFirstFile = join(scratchDir, 'fixture-3arg-motion-type-not-first.ts');
  writeFileSync(
    threeArgTypeNotFirstFile,
    `import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { key: 'size', label: 'Size', type: 'slider', min: 10, max: 100, step: 1, defaultValue: 50 },
  // Motion-offset carrier with type NOT first (symmetric range, default 0).
  { key: 'bias', label: 'Tone Bias', type: 'slider', min: -0.4, max: 0.4, step: 0.02, defaultValue: 0, advanced: true },
];

export const fixture = {
  name: 'fixture-3arg-motion-type-not-first',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  // Escape 2: renamed local list as the 4th arg (not literally
  // getStaticParamKeys(paramDefs)) — the old test only bans the identifier
  // STATIC_PARAM_KEYS by name, so a renamed const slips through it.
  const renamedConstFile = join(scratchDir, 'fixture-renamed-const.ts');
  writeFileSync(
    renamedConstFile,
    `import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { type: 'slider', key: 'size', label: 'Size', min: 10, max: 100, step: 1, defaultValue: 50 },
];

const RENAMED_KEYS = ['size'];

export const fixture = {
  name: 'fixture-renamed-const',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, RENAMED_KEYS);
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  // Escape 3 (robustness, not one of the three named bugs): a multiline call
  // with a bad 4th arg — proves the balanced-paren parser doesn't miss/
  // misparse a call just because it spans several lines.
  const multilineBadFile = join(scratchDir, 'fixture-multiline-bad.ts');
  writeFileSync(
    multilineBadFile,
    `import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { type: 'slider', key: 'size', label: 'Size', min: 10, max: 100, step: 1, defaultValue: 50 },
];

const STATIC_KEYS = [...['size']];

export const fixture = {
  name: 'fixture-multiline-bad',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(
      options,
      paramDefs,
      rand,
      STATIC_KEYS,
    );
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  // Negative control: a correctly-formed multiline call (getStaticParamKeys
  // split across lines) must NOT be flagged — proves the whitespace-
  // insensitive comparison doesn't false-positive on reformatted-but-correct
  // calls.
  const multilineOkFile = join(scratchDir, 'fixture-multiline-ok.ts');
  writeFileSync(
    multilineOkFile,
    `import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { type: 'slider', key: 'size', label: 'Size', min: 10, max: 100, step: 1, defaultValue: 50 },
];

export const fixture = {
  name: 'fixture-multiline-ok',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(
      options,
      paramDefs,
      rand,
      getStaticParamKeys(
        paramDefs,
      ),
    );
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  // Negative control: a bare 3-arg call is FINE when paramDefs has no
  // motion-offset-shaped slider (the omission is behaviorally inert) — proves
  // the scoped rule doesn't spuriously flag the ~1,800 ordinary patterns that
  // shape the current tree (see lint-param-keysets.mjs's header comment).
  const threeArgCleanFile = join(scratchDir, 'fixture-3arg-clean.ts');
  writeFileSync(
    threeArgCleanFile,
    `import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs = [
  { type: 'slider', key: 'size', label: 'Size', min: 10, max: 100, step: 1, defaultValue: 50 },
];

export const fixture = {
  name: 'fixture-3arg-clean',
  paramDefs,
  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const size = getParam(options, paramDefs, 'size');
  },
};
`,
  );

  const violations = runRule1(scratchDir);

  const v1 = findViolation(violations, threeArgFile, (v) => /missing the 4th/.test(v.message));
  check(
    'Rule 1 escape 1 (3-arg call + motion-offset slider) reported with file:line',
    !!v1 && v1.line === 14,
  );

  const v1b = findViolation(
    violations,
    threeArgTypeNotFirstFile,
    (v) => /missing the 4th/.test(v.message) && /bias/.test(v.message),
  );
  check(
    'Rule 1 escape 1b (3-arg + motion-offset slider with type NOT first) reported with file:line',
    !!v1b && v1b.line === 14,
  );

  const v2 = findViolation(violations, renamedConstFile, (v) => /must be exactly/.test(v.message));
  check(
    'Rule 1 escape 2 (renamed-const 4th arg) reported with file:line',
    !!v2 && v2.line === 14,
  );

  const v3 = findViolation(violations, multilineBadFile, (v) => /must be exactly/.test(v.message));
  check(
    'Rule 1 escape 3 (multiline call, bad 4th arg) reported with file:line',
    !!v3 && v3.line === 14,
  );

  const okViolations = violations.filter((v) => v.file === multilineOkFile);
  check('Rule 1 does NOT flag a correctly-formed multiline call', okViolations.length === 0);

  const cleanViolations = violations.filter((v) => v.file === threeArgCleanFile);
  check(
    'Rule 1 does NOT flag a 3-arg call when paramDefs has no motion-offset slider',
    cleanViolations.length === 0,
  );
} finally {
  rmSync(scratchDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Rule 2 — anti-regrowth identifiers
// ---------------------------------------------------------------------------

const rule2ScratchDir = mkdtempSync(join(tmpdir(), 'lint-param-keysets-selftest-rule2-'));
try {
  const cleanCoreDir = join(rule2ScratchDir, 'core-clean');
  const badCoreDir = join(rule2ScratchDir, 'core-bad');
  mkdirSync(cleanCoreDir);
  mkdirSync(badCoreDir);

  writeFileSync(
    join(cleanCoreDir, 'pattern-oversample-compensation.ts'),
    `export function getGranularityParamKey(name) {
  return name === 'fixture' ? 'granularity' : undefined;
}
`,
  );
  writeFileSync(
    join(badCoreDir, 'pattern-oversample-compensation.ts'),
    `const GRANULARITY_GETPARAM_ONLY = new Set(['fixture']);

export function granularityIsSeedRandomized(name) {
  return !GRANULARITY_GETPARAM_ONLY.has(name);
}
`,
  );

  const regrowthViolations = checkAntiRegrowth(badCoreDir);
  check(
    'Rule 2 flags retired core exclusion identifiers with file:line',
    regrowthViolations.length === 3 &&
      regrowthViolations.every((v) => v.file.endsWith('pattern-oversample-compensation.ts') && v.line > 0),
  );
  check('Rule 2 does NOT flag clean core source', checkAntiRegrowth(cleanCoreDir).length === 0);
} finally {
  rmSync(rule2ScratchDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log('');
console.log(`Results: ${PASS} passed, ${FAIL} failed`);
process.exit(FAIL > 0 ? 1 : 0);
