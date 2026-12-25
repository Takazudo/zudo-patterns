/**
 * Cross-surface key-set parity gate (Param Parity epic, pgen#3592).
 *
 * D1 canonical rule (locked by the pgen#3591 decision spike): pattern-local
 * key-set narrowing is BANNED. Every pattern's `generate()` must randomize
 * exactly `getStaticParamKeys(paramDefs)` instead of a hand-written local
 * list (formerly `STATIC_PARAM_KEYS` or similar). This makes CLI
 * `generate()`, the viewer's `displayParams`/`computeSeedRandomizedParams`,
 * and `modulation-center.ts` converge on the same key-set by construction.
 *
 * This test is REGISTRY-DRIVEN (iterates `patternsByName` + every pattern
 * source file) rather than hand-listing the 32 files the migration touched,
 * so it auto-covers any pattern added later.
 *
 * Three independent checks:
 *
 *   (1) Static source scan — every `*.ts` file directly under
 *       `packages/patterns/src/patterns/` is scanned for a 4-arg
 *       `randomizeDefaults(options, paramDefs, rand, ...)` call. If found,
 *       the 4th argument MUST be exactly `getStaticParamKeys(paramDefs)` —
 *       never a raw array literal (the banned `STATIC_PARAM_KEYS` shape) or
 *       any other narrowed list. This is what "generate() no longer
 *       narrows" means, and it's machine-checkable without rendering
 *       anything, so it also catches any future regression.
 *
 *   (2) Core function symmetry — for every registered pattern's paramDefs,
 *       `randomizeDefaults(opts, defs, rand, getStaticParamKeys(defs))` and
 *       `getEffectiveParams(seed, defs, createRandom, getStaticParamKeys(defs))`
 *       resolve to identical values for every key from the same seed. This
 *       is the literal "effective key-set that generate() resolves equals
 *       getStaticParamKeys(paramDefs)" assertion from the issue, applied
 *       registry-wide (CPU generate() path vs. viewer displayParams path).
 *
 *   (3) Render-boundary probe — statically extracts literal `getParam()`
 *       keys from each registered pattern's `generate()` body, then verifies
 *       those reads resolve from a render-boundary stamped params map exactly
 *       as `getEffectiveParams(seed, defs, createRandom,
 *       getStaticParamKeys(defs))` resolves them. This locks the pgen#3648/pgen#3656
 *       boundary contract for getParam-only CPU fallbacks without rendering.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  createRandom,
  getEffectiveParams,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  type ColorScheme,
  type ParamDef,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../index.js';

const PATTERNS_DIR = dirname(fileURLToPath(import.meta.url)) + '/..';

const STUB_SCHEME: ColorScheme = {
  id: 'builtin:test-8',
  name: 'Test 8',
  palette: ['#101820', '#f4d35e', '#ee964b', '#f95738', '#0d3b66', '#5fa8d3', '#62b6cb', '#cae9ff'],
};

type CallSpan = { start: number; text: string };

interface KeysetLintModule {
  findCalls: (name: string, source: string) => CallSpan[];
  runRule1: (rootDir: string) => unknown[];
  splitTopLevelArgs: (args: string) => string[];
  stripComments: (source: string) => string;
  walkPatternSourceFiles: (rootDir: string) => string[];
}

// @ts-expect-error JS guard script has no TS declaration; Vitest loads it as ESM.
const keysetLintModule = await import('../../../../../scripts/lint-param-keysets.mjs') as KeysetLintModule;
const {
  findCalls,
  runRule1,
  splitTopLevelArgs,
  stripComments,
  walkPatternSourceFiles,
} = keysetLintModule;

type PatternSourceInfo = {
  file: string;
  generateReadKeys: string[];
  dynamicGetParamCalls: string[];
};

function findMatchingClose(src: string, openIdx: number, openChar: string, closeChar: string): number {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === openChar) depth++;
    else if (c === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function literalStringArg(arg: string): string | null {
  const m = arg.trim().match(/^['"]([^'"]+)['"]$/);
  return m?.[1] ?? null;
}

function findObjectMethodBody(objectBlock: string, methodName: string): string | null {
  const calls = findCalls(methodName, objectBlock) as CallSpan[];
  for (const call of calls) {
    const afterArgs = call.start + call.text.length;
    const braceStart = objectBlock.indexOf('{', afterArgs);
    if (braceStart === -1) continue;

    const between = objectBlock.slice(afterArgs, braceStart);
    if (!/^[\s:\w$<>,.\[\]|&?]+$/.test(between)) continue;

    const braceEnd = findMatchingClose(objectBlock, braceStart, '{', '}');
    if (braceEnd === -1) continue;
    return objectBlock.slice(braceStart + 1, braceEnd);
  }
  return null;
}

function extractGetParamKeys(body: string): Pick<PatternSourceInfo, 'generateReadKeys' | 'dynamicGetParamCalls'> {
  const keys = new Set<string>();
  const dynamicGetParamCalls: string[] = [];

  for (const call of findCalls('getParam', body) as CallSpan[]) {
    const inner = call.text.slice(call.text.indexOf('(') + 1, -1);
    const args = splitTopLevelArgs(inner);
    const key = args.length >= 3 ? literalStringArg(args[2]) : null;
    if (key) {
      keys.add(key);
    } else {
      dynamicGetParamCalls.push(call.text.replace(/\s+/g, ' ').trim());
    }
  }

  return {
    generateReadKeys: [...keys].sort(),
    dynamicGetParamCalls,
  };
}

function buildPatternSourceMap(): Map<string, PatternSourceInfo> {
  const sourceByPattern = new Map<string, PatternSourceInfo>();

  for (const file of walkPatternSourceFiles(PATTERNS_DIR) as string[]) {
    const raw = readFileSync(file, 'utf8');
    const stripped = stripComments(raw);
    const constStrings = new Map<string, string>();
    for (const m of stripped.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([^'"]+)['"]/g)) {
      constStrings.set(m[1]!, m[2]!);
    }

    const exportRe = /\bexport\s+const\s+[A-Za-z_$][\w$]*\s*:\s*PatternGenerator\s*=\s*{/g;
    let m;
    while ((m = exportRe.exec(stripped))) {
      const braceStart = stripped.indexOf('{', m.index);
      if (braceStart === -1) continue;
      const braceEnd = findMatchingClose(stripped, braceStart, '{', '}');
      if (braceEnd === -1) continue;

      const block = stripped.slice(braceStart, braceEnd + 1);
      const nameM = block.match(/\bname:\s*(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))/);
      const patternName = nameM?.[1] ?? (nameM?.[2] ? constStrings.get(nameM[2]) : undefined);
      if (!patternName) continue;

      const generateBody = findObjectMethodBody(block, 'generate');
      const info = extractGetParamKeys(generateBody ?? '');
      sourceByPattern.set(patternName, { file, ...info });
    }
  }

  return sourceByPattern;
}

describe('keyset parity gate (#3592 — D1 canonical rule)', () => {
  describe('static source scan — no pattern-local key-set narrowing', () => {
    it('runRule1() reports no randomizeDefaults key-set violations', () => {
      const files = walkPatternSourceFiles(PATTERNS_DIR) as string[];
      expect(files.length).toBeGreaterThan(1000); // sanity: didn't resolve to the wrong dir
      expect(runRule1(PATTERNS_DIR)).toEqual([]);
    });
  });

  describe('registry-wide: randomizeDefaults / getEffectiveParams agree on getStaticParamKeys', () => {
    const SEED = 1234567;

    for (const pattern of patternsByName.values()) {
      const defs: ParamDef[] | undefined = pattern.paramDefs;
      if (!defs || defs.length === 0) continue;

      it(`${pattern.name}: generate()'s effective key-set matches getStaticParamKeys(paramDefs)`, () => {
        const keys = getStaticParamKeys(defs);

        // CPU generate() path: randomizeDefaults writes the static keys into
        // options.params, everything else falls back to defaultValue via getParam.
        const rand = createRandom(SEED);
        const opts: PatternOptions = {
          width: 100,
          height: 100,
          rand,
          colorScheme: STUB_SCHEME,
          params: undefined,
        };
        const resolvedByRandomize = randomizeDefaults(opts, defs, rand, keys).params ?? {};

        // Viewer displayParams path: getEffectiveParams from the SAME seed.
        const resolvedByEffective = getEffectiveParams(SEED, defs, createRandom, keys);

        for (const def of defs) {
          const viaRandomize = resolvedByRandomize[def.key] ?? def.defaultValue;
          const viaEffective = resolvedByEffective[def.key];
          expect(viaRandomize, `${pattern.name}.${def.key} (randomizeDefaults vs getEffectiveParams)`).toBe(
            viaEffective,
          );
        }
      });
    }
  });

  describe('registry-wide: render-boundary stamped params cover generate() getParam reads', () => {
    const PROBE_SEED = 987654321;
    const sourceByPattern = buildPatternSourceMap();

    it('every registered generate() getParam read resolves to the static-key getEffectiveParams value', () => {
      const failures: string[] = [];

      for (const pattern of patternsByName.values()) {
        const info = sourceByPattern.get(pattern.name);
        if (!info) {
          failures.push(`${pattern.name}: no exported PatternGenerator source file found`);
          continue;
        }

        if (info.dynamicGetParamCalls.length > 0) {
          failures.push(
            `${pattern.name}: generate() has non-literal getParam key call(s): ${info.dynamicGetParamCalls.join('; ')}`,
          );
          continue;
        }

        if (info.generateReadKeys.length === 0) continue;

        const defs: ParamDef[] = pattern.paramDefs ?? [];
        const defsByKey = new Map(defs.map((def) => [def.key, def]));
        const missingDefs = info.generateReadKeys.filter((key) => !defsByKey.has(key));
        if (missingDefs.length > 0) {
          failures.push(`${pattern.name}: generate() reads key(s) missing from paramDefs: ${missingDefs.join(', ')}`);
          continue;
        }

        const expected = getEffectiveParams(PROBE_SEED, defs, createRandom, getStaticParamKeys(defs));
        const renderBoundaryOptions: PatternOptions = {
          width: 100,
          height: 100,
          rand: createRandom(PROBE_SEED),
          colorScheme: STUB_SCHEME,
          params: { ...expected },
        };

        for (const key of info.generateReadKeys) {
          const actual = getParam(renderBoundaryOptions, defs, key);
          if (Math.abs(actual - expected[key]) > 1e-12) {
            failures.push(
              `${pattern.name}.${key}: render-boundary getParam() read ${actual}; expected ${expected[key]} from ` +
                `getEffectiveParams(seed, defs, createRandom, getStaticParamKeys(defs))`,
            );
          }
        }
      }

      expect(failures).toEqual([]);
    });
  });
});
