#!/usr/bin/env node
/**
 * lint-param-keysets.mjs — mechanical guard for the D1 canonical
 * `randomizeDefaults` key-set rule (Param Parity epic pgen#3590, decision spike
 * pgen#3591, applied in pgen#3592, sub pgen#3596).
 *
 * `packages/patterns/src/patterns/__tests__/keyset-parity.test.ts` (pgen#3592)
 * already source-scans for this, but an adversarial review of that test found
 * two coverage escapes in its regex (`CALL_RE` requires a literal 4th-argument
 * comma, and only bans the identifier `STATIC_PARAM_KEYS` by name) — see the
 * per-rule comments below. This script is the build-time / pre-push
 * counterpart, closes those escapes, and adds a second, independent rule: the
 * pgen#3656 anti-regrowth guard for the retired getParam-only exclusion path.
 *
 * ## Rule 1 — every `randomizeDefaults(...)` call passes exactly
 * `getStaticParamKeys(paramDefs)` as its 4th argument
 *
 * Two sub-checks, both closing a named escape from the adversarial review:
 *
 *   (a) **Explicit 4th argument.** When a call supplies 4+ args, the 4th MUST
 *       be exactly `getStaticParamKeys(<paramDefsIdent>)`, where
 *       `<paramDefsIdent>` is literally the call's own 2nd argument (in
 *       practice always the identifier `paramDefs`). ANY other value — a
 *       renamed local const (`STATIC_KEYS`, `PARAM_KEYS`, `[...KEYS]`), a
 *       stale `STATIC_PARAM_KEYS`, or `getStaticParamKeys` called on the
 *       wrong identifier — is a hard, unconditional violation. This closes
 *       the "renamed local list" escape: the old test only bans the
 *       identifier `STATIC_PARAM_KEYS` by name, so a narrowing list under any
 *       other name slips through it.
 *
 *   (b) **Missing 4th argument (fewer than 4 args).** `randomizeDefaults`'s
 *       `keysToRandomize` param is optional — omitting it entirely (the bare
 *       `randomizeDefaults(options, paramDefs, rand)` 3-arg form) makes
 *       `randomizeSet` `null`, which unconditionally writes EVERY seed-
 *       randomized slider/select, INCLUDING motion-offset carriers that
 *       `getStaticParamKeys(paramDefs)` would exclude (see
 *       `isMotionOffsetSlider` in `packages/sdk/src/randomize-defaults.ts`).
 *       This is the exact bug class pgen#3592 fixed — and the old test's
 *       `CALL_RE` requires a comma + 4th argument to match at all, so a bare
 *       3-arg call produces zero regex matches and silently passes.
 *
 *       Ground truth on this tree (audited while writing this lint): ~1,800
 *       of ~1,830 `randomizeDefaults(...)` call sites use the bare 3-arg
 *       form. For the overwhelming majority this is behaviorally INERT today
 *       — `getStaticParamKeys(paramDefs)` and "no restriction" resolve to the
 *       identical key-set whenever the pattern's own `paramDefs` contains no
 *       motion-offset-shaped slider (symmetric range, `default: 0`), which is
 *       the ONLY condition under which the two forms can diverge. Failing
 *       the guard on all ~1,800 of them would (1) contradict the actual
 *       state of the D1 rule — pgen#3592's own scope was the 32 files that had
 *       genuine narrowing, never a repo-wide rewrite to the explicit form —
 *       and (2) make this gate permanently red for the whole registry from
 *       the moment it's wired into `run-guards.sh`, which defeats the guard
 *       (a gate nobody can keep green gets bypassed, not fixed).
 *
 *       So this check fires exactly when the omission CAN diverge: a <4-arg
 *       call is a violation iff the same file's `paramDefs` contains at
 *       least one motion-offset-shaped slider. That is mechanically
 *       equivalent to "this pattern has a param that would be silently
 *       re-randomized" — the literal harm the escape review named — while
 *       leaving patterns with no such param alone. It's still a real
 *       regression net: if a maintainer later adds a motion-offset slider to
 *       a currently-3-arg pattern without switching to the 4-arg form, this
 *       check starts failing for that exact file on the next lint run.
 *
 *       Auditing this tree with the scoped rule turned up 2 pre-existing
 *       misses from pgen#3592's file-list audit (which only searched for
 *       explicit narrowing arrays, not bare omission):
 *       `floret-hexagon-rosette.ts` (`twist`) and `lissajous-weave.ts`
 *       (`weavePhase`). Both were converted to the canonical 4-arg form as
 *       part of landing this lint, so the tree is genuinely green, not
 *       green-by-narrowing-the-rule.
 *
 *   Both sub-checks parse every `randomizeDefaults(` call by balancing
 *   parens over the full (comment-stripped) file text rather than a
 *   single-line regex, so multiline calls are handled the same as one-liners
 *   — the 3rd named escape from the review.
 *
 * ## Rule 2 — retired getParam-only exclusion anti-regrowth (pgen#3656)
 *
 * The old pgen#3594 fix used a core-side `GRANULARITY_GETPARAM_ONLY` exclusion set
 * and `granularityIsSeedRandomized()` helper to special-case GPU patterns whose
 * CPU fallback read params only through `getParam()`. That model is obsolete:
 * the render boundary now stamps seed-effective params before `generate()` on
 * both direct and oversample paths, using
 * `getEffectiveParams(seed, defs, createRandom, getStaticParamKeys(defs))`.
 * A getParam-only fallback therefore reads the same seed-resolved values as the
 * viewer/GPU lane; there is no per-pattern exclusion to maintain.
 *
 * Rule 2 fails when `GRANULARITY_GETPARAM_ONLY` or `granularityIsSeedRandomized`
 * reappears in the SDK or in the patterns package. The render boundaries that
 * stamp the params belong to the applications, so they are checked there.
 *
 * Dependency-free source scanner. Run:
 * `node scripts/lint-param-keysets.mjs`.
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(__dirname, '..');
export const DEFAULT_PATTERNS_DIR = join(REPO_ROOT, 'packages/patterns/src/patterns');
export const DEFAULT_SHARED_SRC_DIRS = ['packages/sdk/src', 'packages/patterns/src'].map((dir) => join(REPO_ROOT, dir));
const RETIRED_CORE_IDENTIFIERS = ['GRANULARITY_GETPARAM_ONLY', 'granularityIsSeedRandomized'];

// ---------------------------------------------------------------------------
// Shared source-text helpers
// ---------------------------------------------------------------------------

/**
 * Strip `//` line comments and `/* *\/` block comments, string/template-
 * literal aware, WITHOUT changing line numbers (every character removed is
 * replaced with a space; newlines are always preserved in place). This lets
 * every downstream offset-based line-number lookup (`lineAt`) stay accurate
 * against the ORIGINAL file, and prevents doc-comment prose like
 * "Do NOT call randomizeDefaults()" from being mistaken for a real call.
 */
export function stripComments(src) {
  let out = '';
  let i = 0;
  let inStr = null; // one of ', ", `
  while (i < src.length) {
    const c = src[i];
    const c2 = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === inStr) inStr = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      inStr = c;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && c2 === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Find every `<name>(...)` call in `src` by balancing parens from the
 * opening `(` — robust to the call spanning multiple lines (the 3rd escape
 * named in the review), unlike a single-line regex.
 */
export function findCalls(name, src) {
  const calls = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(src))) {
    const start = m.index;
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') depth--;
      i++;
    }
    calls.push({ start, text: src.slice(start, i) });
  }
  return calls;
}

/** Split a call's argument text on top-level commas (depth-aware over `()[]{}`). */
export function splitTopLevelArgs(argsStr) {
  const args = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < argsStr.length; i++) {
    const c = argsStr[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) {
      args.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  if (cur.trim().length > 0) args.push(cur);
  return args.map((a) => a.trim());
}

/** 1-based line number of `idx` in a comment-stripped source (newlines are preserved by stripComments). */
export function lineAt(strippedSrc, idx) {
  let line = 1;
  const end = Math.min(idx, strippedSrc.length);
  for (let i = 0; i < end; i++) {
    if (strippedSrc[i] === '\n') line++;
  }
  return line;
}

/**
 * Return a function body's source span from a comment-stripped source file.
 * Handles ordinary declarations such as `export async function renderPattern(...) { ... }`.
 */
export /**
 * Whitespace- and trailing-comma-insensitive equality — tolerates a call (or
 * its 4th arg) reformatted across lines by a formatter that adds trailing
 * commas in multiline argument lists (e.g. `getStaticParamKeys(\n  paramDefs,\n)`).
 */
function normalizeForCompare(s) {
  return s.replace(/\s+/g, '').replace(/,\)/g, ')');
}

/**
 * Find `key`s of slider ParamDefs shaped like a motion-offset carrier:
 * symmetric signed range (`min === -max`, `max > 0`) with `defaultValue: 0`.
 * Mirrors `isMotionOffsetSlider()` in `packages/sdk/src/randomize-defaults.ts`
 * — the exact predicate `getStaticParamKeys` uses to exclude these from
 * seed-randomization writes.
 */
export function findMotionOffsetSliderKeys(strippedSrc) {
  const keys = [];
  // Trigger on `type: 'slider'` ANYWHERE in the object literal — NOT anchored to
  // it being the FIRST property. Pattern authors write both `{ type: 'slider',
  // key: … }` and `{ key: …, label: …, type: 'slider', … }`; anchoring on
  // `{ type:` silently missed the latter (e.g. ordered-bayer-dither `bias`,
  // diagonal-line-screen `dutyBias`). For each match, brace-match the ENCLOSING
  // literal by scanning backward (depth-aware) to its `{` and forward to its `}`.
  const typeRe = /type:\s*['"]slider['"]/g;
  const seen = new Set();
  let m;
  while ((m = typeRe.exec(strippedSrc))) {
    // Scan backward to the enclosing '{' (skip balanced '}'…'{' pairs).
    let depth = 0;
    let braceStart = -1;
    for (let i = m.index; i >= 0; i--) {
      const c = strippedSrc[i];
      if (c === '}') depth++;
      else if (c === '{') {
        if (depth === 0) { braceStart = i; break; }
        depth--;
      }
    }
    if (braceStart === -1 || seen.has(braceStart)) continue;
    seen.add(braceStart);
    // Scan forward to the matching '}'.
    let d2 = 0;
    let braceEnd = -1;
    for (let j = braceStart; j < strippedSrc.length; j++) {
      const c = strippedSrc[j];
      if (c === '{') d2++;
      else if (c === '}') { d2--; if (d2 === 0) { braceEnd = j + 1; break; } }
    }
    if (braceEnd === -1) continue;
    const block = strippedSrc.slice(braceStart, braceEnd);
    const minM = block.match(/\bmin:\s*(-?\d+(?:\.\d+)?)/);
    const maxM = block.match(/\bmax:\s*(-?\d+(?:\.\d+)?)/);
    const defM = block.match(/\bdefaultValue:\s*(-?\d+(?:\.\d+)?)/);
    const keyM = block.match(/\bkey:\s*'([^']+)'/);
    if (minM && maxM && defM) {
      const min = parseFloat(minM[1]);
      const max = parseFloat(maxM[1]);
      const def = parseFloat(defM[1]);
      if (def === 0 && max > 0 && min === -max) {
        keys.push(keyM ? keyM[1] : '(unnamed slider)');
      }
    }
  }
  return keys;
}

// ---------------------------------------------------------------------------
// File walking
// ---------------------------------------------------------------------------

/** Recursively collect source files under `dir`, skipping `__tests__/` and declaration files. */
export function walkSourceFiles(dir, extensions = ['.ts']) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full, extensions));
    } else if (
      entry.isFile() &&
      extensions.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Recursively collect `*.ts` pattern source files under `dir`, skipping `__tests__/` and `.d.ts`. */
export function walkPatternSourceFiles(dir) {
  return walkSourceFiles(dir, ['.ts']);
}

// ---------------------------------------------------------------------------
// Rule 1 — randomizeDefaults key-set
// ---------------------------------------------------------------------------

export function checkRandomizeDefaultsCallsInSource(file, rawSrc) {
  const violations = [];
  const stripped = stripComments(rawSrc);
  const calls = findCalls('randomizeDefaults', stripped);

  // Sanity net: ban the retired STATIC_PARAM_KEYS identifier outright, even
  // if it somehow survives unused / not wired into a real call site. Matches
  // the existing vitest test's belt to this lint's suspenders.
  const staleIdx = stripped.search(/\bSTATIC_PARAM_KEYS\b/);
  if (staleIdx !== -1) {
    violations.push({
      file,
      line: lineAt(stripped, staleIdx),
      message:
        'references the retired "STATIC_PARAM_KEYS" identifier — pattern-local key-set narrowing is banned ' +
        '(D1 canonical rule, #3592). Use getStaticParamKeys(paramDefs) instead.',
    });
  }

  if (calls.length === 0) return violations;

  const motionOffsetKeys = findMotionOffsetSliderKeys(stripped);

  for (const call of calls) {
    const inner = call.text.slice(call.text.indexOf('(') + 1, -1);
    const args = splitTopLevelArgs(inner);
    const line = lineAt(stripped, call.start);

    if (args.length < 4) {
      // Escape (b): see the header comment for why this is scoped to
      // "paramDefs actually has a motion-offset-shaped slider" rather than
      // firing on every <4-arg call.
      if (motionOffsetKeys.length > 0) {
        violations.push({
          file,
          line,
          message:
            `randomizeDefaults() called with ${args.length} arg(s) — missing the 4th ` +
            `"getStaticParamKeys(paramDefs)" argument. This pattern's paramDefs has motion-offset-shaped ` +
            `slider(s) [${motionOffsetKeys.join(', ')}] (symmetric range, default 0) that would be silently ` +
            `seed-randomized instead of pinned at 0 — the exact #3592 bug class. Fix: ` +
            `randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs)).`,
        });
      }
      continue;
    }

    const paramDefsIdent = args[1];
    const fourthRaw = args[3];
    const fourthPretty = fourthRaw.replace(/\s+/g, ' ').trim();
    const expected = `getStaticParamKeys(${paramDefsIdent})`;
    if (normalizeForCompare(fourthRaw) !== normalizeForCompare(expected)) {
      violations.push({
        file,
        line,
        message:
          `randomizeDefaults() 4th arg must be exactly ${expected} — found "${fourthPretty}". Pattern-local ` +
          `key-set narrowing is banned (D1 canonical rule, #3592): replace any local list (STATIC_PARAM_KEYS, ` +
          `a renamed const, an array literal) with ${expected}.`,
      });
    }
  }

  return violations;
}

export function runRule1(patternsDir = DEFAULT_PATTERNS_DIR) {
  const violations = [];
  for (const file of walkPatternSourceFiles(patternsDir)) {
    const rawSrc = readFileSync(file, 'utf8');
    violations.push(...checkRandomizeDefaultsCallsInSource(file, rawSrc));
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Rule 2 — retired getParam-only exclusion anti-regrowth
// ---------------------------------------------------------------------------

export function checkAntiRegrowth(sourceDir) {
  const violations = [];

  for (const file of walkSourceFiles(sourceDir, ['.ts', '.tsx'])) {
    const rawSrc = readFileSync(file, 'utf8');

    for (const ident of RETIRED_CORE_IDENTIFIERS) {
      const re = new RegExp(`\\b${ident}\\b`, 'g');
      let m;
      while ((m = re.exec(rawSrc))) {
        violations.push({
          file,
          line: lineAt(rawSrc, m.index),
          message:
            `shared code must not reintroduce the retired getParam-only granularity exclusion identifier "${ident}". ` +
            `Render boundaries now stamp seed-effective params with getEffectiveParams(..., ` +
            `getStaticParamKeys(...)); do not restore the old per-pattern exclusion path (#3656).`,
        });
      }
    }
  }

  return violations;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export async function main() {
  const rule1 = runRule1();
  const rule2 = DEFAULT_SHARED_SRC_DIRS.flatMap(checkAntiRegrowth);
  const all = [...rule1, ...rule2];

  console.log('lint-param-keysets — D1 canonical randomizeDefaults key-set guard (#3596)');
  console.log('──────────────────────────────────────────────────────────────────────────');
  console.log(`Rule 1 (randomizeDefaults key-set narrowing): ${rule1.length} violation(s)`);
  console.log(`Rule 2 (retired identifiers):                 ${rule2.length} violation(s)`);
  console.log('');

  if (all.length === 0) {
    console.log('PASS: no key-set narrowing and no retired identifier found.');
    return 0;
  }

  for (const v of all) {
    const loc = v.line > 0 ? `${relative(REPO_ROOT, v.file)}:${v.line}` : relative(REPO_ROOT, v.file);
    console.log(`FAIL ${loc}`);
    console.log(`  ${v.message}`);
    console.log('');
  }
  console.log(`FAIL: ${all.length} violation(s).`);
  return 1;
}

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  main().then((code) => process.exit(code));
}
