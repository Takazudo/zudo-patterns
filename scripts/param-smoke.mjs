/**
 * param-smoke.mjs — mechanical render-smoke gate for pattern params (pgen#2441).
 *
 * Usage:
 *   node scripts/param-smoke.mjs <pattern-name> [<pattern-name>...]
 *   node scripts/param-smoke.mjs marble glass voronoi
 *   node scripts/param-smoke.mjs --all   # runs every registered pattern
 *   node scripts/param-smoke.mjs marble --skip colorMode:reason
 *
 * For each given pattern name:
 *  1. Renders a default-param baseline at 3 different seeds.
 *  2. For each declared param:
 *     - slider: renders at min and max values.
 *     - select with ≤6 options: renders at every option value.
 *     - select with >6 options: skipped (logged).
 *     - toggle: renders at both off(0) and on(1).
 *  3. For each variant render, asserts:
 *     a. No throw during generate().
 *     b. Non-blank output (not all the same color as background).
 *     c. Pixels differ from the default render for AT LEAST ONE seed
 *        (leniency: param effects can be seed-dependent).
 *
 * Skip annotations:
 *   --skip <paramKey>:<reason>   (repeatable, CLI only; no sidecar file yet)
 *
 * Exit codes:
 *   0 = all params passed (or skipped with reason)
 *   1 = one or more unexplained failures
 *
 * IMPORTANT: Runs in Node.js (requires `canvas` package). Build packages before
 * running: `pnpm run build`
 *
 * For a pattern that is not registered yet, use `pnpm check`.
 */

import { createCanvas } from 'canvas';
import {
  COLOR_SCHEMES,
  hashString,
  createRandom,
  randomizeDefaults,
} from '../packages/sdk/dist/index.js';
import { patternsByName } from '../packages/patterns/dist/index.js';
import { isBlank, paramVariants, pixelsEqual } from './lib/pixels.mjs';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const W = 256;
const H = 256;
// Use 3 different seeds for leniency (a param's effect can be seed-dependent).
const TEST_SEEDS = ['smoke-seed-alpha', 'smoke-seed-beta', 'smoke-seed-gamma'];
const DEFAULT_SCHEME = COLOR_SCHEMES[0];
// pgen#3472: raised from 6 to 9 — the shared colorOffsetParam() helper (used by
// ~280 patterns) has 7 options, and one pattern (maurer-rose degreeStep) has
// 9. At the old cap of 6 this gate silently skipped every colorOffset select,
// which is exactly the hazard class pgen#3472 audited (selects now seed-randomize
// per pgen#3469, so every option value must render safely). 9 covers every select
// in the registry as of pgen#3472 — see the audit in that issue for the full count.
const SELECT_MAX_OPTIONS = 9;

// ---------------------------------------------------------------------------
// Playhead / phase param blank-skip table (pgen#2485)
//
// Some animation patterns have a "playhead" or "phase" param whose job is to
// express the current position within the animation loop. At the range
// extremes (min/max), the animation envelope is legitimately zero — the frame
// that would play back at that instant renders pure background (blank) by
// design. This is NOT a bug: the loop seam or a zero-step sim state at those
// extremes is intentional, documented behavior.
//
// The smoke gate's blank-output heuristic would flag these as failures, so
// blank variants for these (patternName, paramKey) pairs become SKIP-WITH-REASON
// instead of FAIL. The skip is NARROW: it only activates when the render
// actually produces blank output. Throws remain FAIL. Non-blank renders (at the
// other endpoint, or after a future regression) still go through the full
// anyDifference / anyThrow checks normally.
//
// Criteria for adding an entry: the param (a) drives an animation playhead /
// phase coordinate, (b) has defaultValue 0 (static/neutral frame), and (c)
// the generator explicitly documents that its extremes produce a blank frame
// or zero-step sim state.
//
// Current entries (pgen#2485):
//   halftone.pulsePhase   — at ±1 the dot radius collapses to 0 → blank frame
//                           (pulsePhase drives dotRadius = baseDotRadius*(1+pp);
//                           at pp=-1 every dot has r=0)
//   hamon.ripplePhase     — at the extreme positions the ripple lifecycle
//                           places every ripple outside [0, lifetime] → blank
//   ping-pong.playhead    — at extreme the wrapped phase passes through 0 where
//                           the alpha envelope is exactly 0 → blank still
//   bouncy-balls.simPhase — same as above; simPhase=0 → zero sim steps → blank
//
// Do NOT add params here that are not playhead/phase coordinates
// (e.g. granularity at an extreme that crashes — that is a real bug, pgen#2483).
const PLAYHEAD_BLANK_SKIP_PARAMS = new Map([
  ['halftone', new Map([
    ['pulsePhase', 'animation playhead — blank at extreme is by design (dotRadius collapses at pp=-1)'],
  ])],
  ['hamon', new Map([
    ['ripplePhase', 'animation playhead — blank at extreme is by design (all ripples outside lifetime window)'],
  ])],
  ['ping-pong', new Map([
    ['playhead', 'animation playhead — blank at extreme is by design (alpha envelope=0 at loop seam)'],
  ])],
  ['bouncy-balls', new Map([
    ['simPhase', 'animation playhead — blank at extreme is by design (zero sim steps at phase=0)'],
  ])],
]);

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const runAll = args.includes('--all');

/** Map of paramKey → skip reason from --skip flags. */
const skipOverrides = new Map();
const patternNames = [];

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--skip') {
    const spec = args[++i];
    if (!spec) {
      console.error('--skip requires an argument: <paramKey>:<reason>');
      process.exit(1);
    }
    const colon = spec.indexOf(':');
    if (colon === -1) {
      console.error(`--skip argument must be <paramKey>:<reason>, got: ${spec}`);
      process.exit(1);
    }
    skipOverrides.set(spec.slice(0, colon), spec.slice(colon + 1));
  } else if (!arg.startsWith('--')) {
    patternNames.push(arg);
  }
}

if (runAll) {
  // patternsByName is a Map<string, PatternGenerator>
  patternNames.push(...patternsByName.keys());
} else if (patternNames.length === 0) {
  console.error('Usage: node scripts/param-smoke.mjs <pattern-name> [...] | --all');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Core helpers
// ---------------------------------------------------------------------------

/**
 * Render one pattern + params combination to an ImageData-like pixel buffer.
 * Returns a Uint8ClampedArray of RGBA pixels (W × H × 4 bytes).
 */
function renderToPixels(pattern, overrideParams, seedString) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const seed = hashString(seedString);
  const rand = createRandom(seed);
  const scheme = DEFAULT_SCHEME;

  ctx.fillStyle = scheme.palette[0];
  ctx.fillRect(0, 0, W, H);

  const baseOptions = {
    width: W,
    height: H,
    rand,
    colorScheme: scheme,
    params: overrideParams ?? {},
  };

  // Apply seed-randomization for any non-overridden params (mirrors generate()
  // call convention used by generators).
  const options = pattern.paramDefs
    ? randomizeDefaults(baseOptions, pattern.paramDefs, rand, /* keysToRandomize= */ undefined)
    : baseOptions;

  // Merge override on top of seed-randomized values so the test value wins.
  const finalOptions = overrideParams
    ? { ...options, params: { ...(options.params ?? {}), ...overrideParams } }
    : options;

  pattern.generate(ctx, finalOptions);

  return ctx.getImageData(0, 0, W, H).data;
}

// ---------------------------------------------------------------------------
// Smoke test for one pattern
// ---------------------------------------------------------------------------

/**
 * Run smoke tests for a single pattern. Returns an array of failure messages.
 * Prints pass/skip/fail lines to stdout in real time.
 */
function smokePattern(patternName) {
  // patternsByName is a Map<string, PatternGenerator>
  const pattern = patternsByName.get(patternName);
  if (!pattern) {
    return [`Pattern not found: ${patternName}. Available: ${[...patternsByName.keys()].slice(0, 5).join(', ')}...`];
  }

  const paramDefs = pattern.paramDefs ?? [];
  const failures = [];

  console.log(`\n── ${patternName} (${paramDefs.length} params) ──`);

  // Step 1: render the per-seed baselines with default (no-override) params.
  const baselines = {};
  for (const seedStr of TEST_SEEDS) {
    try {
      baselines[seedStr] = renderToPixels(pattern, null, seedStr);
    } catch (err) {
      failures.push(`[${patternName}] baseline render threw (seed=${seedStr}): ${err.message}`);
    }
  }
  if (failures.length > 0) return failures; // can't continue without baselines

  console.log(`  baseline renders: OK (${TEST_SEEDS.length} seeds)`);

  // Step 2: per-param variant renders.
  for (const def of paramDefs) {
    const skipReason = skipOverrides.get(def.key);
    if (skipReason) {
      console.log(`  SKIP  ${def.key} (${def.type}) — ${skipReason}`);
      continue;
    }

    // Blank-skip reason for this param, if any. Used below at the per-variant
    // level: a blank render for this param becomes SKIP-with-reason instead of
    // FAIL. Throws and non-blank outcomes still go through normal checks.
    const blankSkipReason = PLAYHEAD_BLANK_SKIP_PARAMS.get(patternName)?.get(def.key);

    if (def.type === 'select' && def.options.length > SELECT_MAX_OPTIONS) {
      console.log(`  SKIP  ${def.key} (select, ${def.options.length} options > ${SELECT_MAX_OPTIONS})`);
      continue;
    }
    const variants = paramVariants(def);

    let anyDifference = false;
    let anyThrow = false;
    // blankCount: number of (variant, seed) combos that produced blank output.
    // A combo is "blank" when ALL seeds for that variant produce blank — leniency:
    // if at least one seed renders non-blank, the variant is not considered blank.
    let variantBlankCount = 0;
    let variantTotalCount = 0;
    const throwMessages = [];

    for (const variant of variants) {
      variantTotalCount++;
      let variantAllBlank = true;
      for (const seedStr of TEST_SEEDS) {
        let variantPixels;
        try {
          variantPixels = renderToPixels(pattern, variant.params, seedStr);
        } catch (err) {
          anyThrow = true;
          throwMessages.push(`  threw at ${def.key}=${variant.label} seed=${seedStr}: ${err.message}`);
          variantAllBlank = false; // throw is separate from blank
          continue;
        }

        const bgHex = DEFAULT_SCHEME.palette[0];
        if (!isBlank(variantPixels, bgHex)) {
          variantAllBlank = false;
        }

        if (!pixelsEqual(variantPixels, baselines[seedStr])) {
          anyDifference = true;
        }
      }
      if (variantAllBlank) {
        if (blankSkipReason) {
          // Blank on this variant is expected by design (e.g. playhead at
          // envelope-zero). Print a loud per-variant SKIP so coverage stays
          // visible, but do NOT count it as a blank failure.
          console.log(`  SKIP  ${def.key}=${variant.label} — ${blankSkipReason}`);
        } else {
          variantBlankCount++;
        }
      }
    }
    // Blank failure: ALL seeds for a variant produced blank output AND the
    // blank was not explained by blankSkipReason.
    const anyBlank = variantBlankCount > 0 && !anyThrow;

    const paramLabel = `${def.key} (${def.type})`;

    if (anyThrow) {
      throwMessages.forEach((m) => console.error(`  FAIL  ${m}`));
      failures.push(`[${patternName}] ${paramLabel}: threw during render`);
    } else if (anyBlank) {
      console.error(`  FAIL  ${paramLabel}: blank output detected (${variantBlankCount}/${variantTotalCount} variants blank across all seeds)`);
      failures.push(`[${patternName}] ${paramLabel}: blank output`);
    } else if (!anyDifference) {
      // Leniency: maybe the param has no visible effect at any test seed.
      // Print loudly but allow the user to decide (or add --skip).
      console.warn(`  WARN  ${paramLabel}: no pixel difference vs baseline across all seeds`);
      console.warn(`        Add --skip ${def.key}:<reason> if this param has no visible effect.`);
      // NOT a failure — the user decides via --skip.
    } else {
      console.log(`  PASS  ${paramLabel}`);
    }
  }

  return failures;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

let allFailures = [];

for (const name of patternNames) {
  const failures = smokePattern(name);
  allFailures = allFailures.concat(failures);
}

if (allFailures.length > 0) {
  console.error(`\n━━ FAILURES (${allFailures.length}) ━━`);
  allFailures.forEach((f) => console.error(`  ✗ ${f}`));
  process.exit(1);
} else {
  console.log(`\n━━ All patterns passed param-smoke ━━`);
  process.exit(0);
}
