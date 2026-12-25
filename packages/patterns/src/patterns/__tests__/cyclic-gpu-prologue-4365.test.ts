/**
 * Cyclic GPU prologue guard (pgen#4365, epic pgen#4362 GPU Palette Parity).
 *
 * The GPU lane resolves a cyclic pattern's foreground order in JS by REPLAYING
 * the CPU's PRNG prefix
 * (`packages/pattern-gen-viewer/src/utils/cyclic-gpu-palette.ts`):
 *
 *   rand = createRandom(hashString(slug))
 *   randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs))
 *   fg = shuffleArray(palette.slice(1), rand)      // setupPatternColors' shuffle
 *   pad fg to 7
 *
 * That replay is only correct while two SOURCE properties hold for every
 * GPU-backed cyclic pattern, and neither is expressible in the type system:
 *
 *   1. **Uniform PRNG position** — `setupPatternColors(options)` is called
 *      IMMEDIATELY after `randomizeDefaults(options, paramDefs, rand,
 *      getStaticParamKeys(paramDefs))`, with no `rand()` draw in between. One
 *      stray draw shifts the whole permutation, silently, for every seed.
 *
 *      Three patterns (`domain-warp`, `marble`, `topographic`, pgen#4408/pgen#4409)
 *      are a documented EXCEPTION to "no rand() draw in between": their
 *      prologue creates a noise field first — `const noise =
 *      createNoise2D(rand);` — burning exactly 255 extra draws (the noise
 *      table's 256-entry Fisher-Yates permutation setup). They carry
 *      `cyclicReplay: 'noise2d'`, and the GPU replay
 *      (`cyclic-gpu-palette.ts`) burns the same 255 draws before shuffling.
 *      This guard admits EXACTLY that one statement in the gap for those
 *      three — nothing else.
 *
 *   2. **Identical pad-to-7 rule** — a short palette yields fewer than 7
 *      foreground colors (pgen#4363 preserves a short palette's true length), and
 *      each pattern pads the remainder itself. The GPU mirror hard-codes one
 *      rule, so all of them must share it.
 *
 * This test re-derives both from source for every `scheme-mode: cyclic` pattern
 * that ships a `.frag`, so any future pattern with a different prologue fails here
 * rather than rendering the wrong colors on one lane only.
 *
 * Pure source-text inspection — nothing is rendered.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PATTERNS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The canonical prologue, as it appears verbatim in every plain GPU-backed
 * cyclic pattern today. `bg` is destructured only by the patterns that paint
 * one (`barber-shimmer`, `liquid-swirl` and `triangle-weave` take `fgColors`
 * alone — their shaders never read `paletteRGB(0)`), hence the optional group.
 */
const PROLOGUE = new RegExp(
  String.raw`options = randomizeDefaults\(options, paramDefs, rand, getStaticParamKeys\(paramDefs\)\);\s*` +
    String.raw`const \{ (?:bg, )?fgColors \} = setupPatternColors\(options\);`,
);

/**
 * The `cyclicReplay: 'noise2d'` variant prologue (pgen#4408/pgen#4409): admits EXACTLY
 * one extra statement in the gap, `const noise = createNoise2D(rand);` —
 * comments are stripped before this is tested (see `stripLineComments`), so
 * this only pins the CODE shape, not the prose around it.
 */
const PROLOGUE_VARIANT_NOISE2D = new RegExp(
  String.raw`options = randomizeDefaults\(options, paramDefs, rand, getStaticParamKeys\(paramDefs\)\);\s*` +
    String.raw`const noise = createNoise2D\(rand\);\s*` +
    String.raw`const \{ (?:bg, )?fgColors \} = setupPatternColors\(options\);`,
);

/** `fgColors.slice(0, 7)` — the truncate half of the pad-to-7 rule. */
const FG_SLICE =
  /const fg = fgColors\.slice\(0, 7\)\.map\(\(hex\) => hexToRgb\(hex\) as \[number, number, number\]\);/;

/**
 * The pad half. `n % n === 0` for every non-zero `n`, so this reduces to
 * "repeat `fg[0]`", with `[128, 128, 128]` (#808080) as the empty-array
 * last resort. The GPU mirror transcribes exactly this.
 */
const FG_PAD =
  /while \(fg\.length < 7\) fg\.push\(fg\[fg\.length % Math\.max\(1, fg\.length\)\] \?\? \[128, 128, 128\]\);/;

/**
 * Strips whole-line `//` comments. Without this, prose mentioning the literal
 * text `rand()` or a code-shaped phrase would itself trip a source-shape
 * regex (pgen#4408 found exactly this trap) — the guards below care about the
 * CODE, not the commentary around it.
 */
function stripLineComments(source: string): string {
  return source
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

/** Pattern source files carrying a `// scheme-mode: cyclic` tag. */
function listCyclicSources(): Array<{
  name: string;
  file: string;
  source: string;
  cyclicReplay: 'noise2d' | undefined;
}> {
  const out: Array<{ name: string; file: string; source: string; cyclicReplay: 'noise2d' | undefined }> = [];
  for (const entry of readdirSync(PATTERNS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue;
    if (entry.name === 'index.ts') continue;
    const file = path.join(PATTERNS_DIR, entry.name);
    const source = readFileSync(file, 'utf8');
    if (!/\/\/\s*scheme-mode:\s*cyclic\b/.test(source)) continue;
    const cyclicReplay = /cyclicReplay:\s*'noise2d'/.test(source) ? 'noise2d' : undefined;
    out.push({ name: entry.name.replace(/\.ts$/, ''), file, source, cyclicReplay });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The subset that ships a GPU shader — the ones pgen#4365's replay acts on. */
function listGpuBackedCyclicSources() {
  return listCyclicSources().filter(({ file }) =>
    existsSync(file.replace(/\.ts$/, '.frag')),
  );
}

const CYCLIC = listCyclicSources();
const GPU_BACKED = listGpuBackedCyclicSources();

describe('cyclic GPU prologue guard (#4365)', () => {
  it('finds the 45 cyclic patterns, 33 of them GPU-backed', () => {
    // Sanity-check the discovery itself before asserting anything about it —
    // a broken walker would otherwise make every assertion below vacuous.
    expect(CYCLIC).toHaveLength(45);
    expect(GPU_BACKED.map((p) => p.name)).toEqual([
      'aurora-borealis-waves',
      'barber-shimmer',
      'bioluminescent-tide',
      'cephalopod-chromatophore-wave',
      'contour-basin-fill-tide',
      'cosmic-dust-vortex',
      'ctenophore-comb-pulse',
      'domain-warp',
      'electric',
      'gradient-mesh',
      'halftone',
      'kelvin-helmholtz-billow-train',
      'lagrangian-dye-fold',
      'liquid-swirl',
      'lissajous-grid',
      'lissajous-weave',
      'marble',
      'microprism-foil-sweep',
      'mobius-ribbon-conveyor',
      'moire',
      'moire-spin',
      'nami',
      'nebula',
      'nebula-veil-drift',
      'rotating-squares',
      'scanline-glitch',
      'sea-surface-sunglint',
      'solar-flare-corona',
      'topographic',
      'triangle-weave',
      'watercolor-bleed',
      'wave-grid',
      'wave-interference',
    ]);
  });

  it('exactly the 3 documented patterns carry the cyclicReplay: \'noise2d\' variant', () => {
    const replayPatterns = GPU_BACKED.filter((p) => p.cyclicReplay === 'noise2d').map((p) => p.name);
    expect(replayPatterns).toEqual(['domain-warp', 'marble', 'topographic']);
  });

  it.each(GPU_BACKED.map((p) => p.name))(
    '%s calls setupPatternColors immediately after randomizeDefaults (no intervening rand() draw, except its declared cyclicReplay variant)',
    (name) => {
      const { source, cyclicReplay } = GPU_BACKED.find((p) => p.name === name)!;
      if (cyclicReplay === 'noise2d') {
        expect(PROLOGUE_VARIANT_NOISE2D.test(stripLineComments(source))).toBe(true);
        // And it must NOT ALSO satisfy the plain prologue — the noise
        // statement genuinely sits in the gap, that is the whole point.
        expect(PROLOGUE.test(source)).toBe(false);
      } else {
        expect(PROLOGUE.test(source)).toBe(true);
      }
    },
  );

  it.each(GPU_BACKED.map((p) => p.name))(
    '%s pads its foreground colors to 7 with the rule the GPU mirror transcribes',
    (name) => {
      const { source } = GPU_BACKED.find((p) => p.name === name)!;
      expect(FG_SLICE.test(source)).toBe(true);
      expect(FG_PAD.test(source)).toBe(true);
    },
  );

  it.each(GPU_BACKED.map((p) => p.name))(
    '%s resolves its colors exactly once — no second setupPatternColors/Render call',
    (name) => {
      // A second call would consume another shuffle from the live `rand`, so
      // the replay's single shuffle would no longer describe what is painted.
      const { source } = GPU_BACKED.find((p) => p.name === name)!;
      const calls = source.match(/setupPattern(?:Colors|Render)\(/g) ?? [];
      expect(calls).toHaveLength(1);
    },
  );

  it('every GPU-backed cyclic pattern shares one pad rule (no per-pattern variants)', () => {
    const padLines = new Set(
      GPU_BACKED.map(({ source }) => source.match(FG_PAD)?.[0] ?? '(missing)'),
    );
    expect([...padLines]).toHaveLength(1);
    expect([...padLines][0]).not.toBe('(missing)');
  });

  // The PROLOGUE regex above is anchored AT `randomizeDefaults`, so it only
  // pins adjacency on the setupPatternColors side and is blind to anything
  // before it. But the replay starts the stream itself — `createRandom(
  // hashString(slug))` then `randomizeDefaults` then the shuffle — so the
  // invariant it actually depends on is the strictly stronger "NO rand() draw
  // anywhere between entering generate() and setupPatternColors" (modulo the
  // one declared cyclicReplay exception).
  //
  // The blind side is where a pattern author would most naturally put a
  // seed-derived constant: `wave-grid` itself has `const seedPhase = rand() *
  // TWO_PI`, currently placed AFTER setupPatternColors. Hoisting it would
  // shift the permutation for every seed and leave this suite green.
  it.each(GPU_BACKED.map((p) => p.name))(
    '%s draws no rand() between entering generate() and setupPatternColors, except its declared cyclicReplay variant',
    (name) => {
      const { source, cyclicReplay } = GPU_BACKED.find((p) => p.name === name)!;
      const start = source.indexOf('generate(ctx');
      expect(start).toBeGreaterThan(-1);
      const end = source.indexOf('setupPatternColors(', start);
      expect(end).toBeGreaterThan(start);
      // Comments stripped first — pgen#4408 found that a comment containing the
      // literal text `rand()` (or, for our stronger check below, the bare
      // word `rand`) would otherwise trip these regexes on prose, not code.
      const prologue = stripLineComments(source.slice(start, end));

      // Exactly one randomizeDefaults — a second would consume a second
      // param-draw run and desynchronise the replay.
      expect(prologue.match(/randomizeDefaults\(/g) ?? []).toHaveLength(1);

      // Mask the two known-safe mentions of the bare `rand` identifier: the
      // `{ ..., rand, ... } = options` destructure (just binds the function
      // reference — no draw) and the required randomizeDefaults(...) call
      // itself (its draws are accounted for by the assertion above, not by
      // this one).
      let masked = prologue
        .replace(/const \{[^}]*\brand\b[^}]*\}\s*=\s*options;/, '')
        .replace(
          /options = randomizeDefaults\(options, paramDefs, rand, getStaticParamKeys\(paramDefs\)\);/,
          '',
        );

      if (cyclicReplay === 'noise2d') {
        // The one sanctioned extra draw (pgen#4408/pgen#4409): createNoise2D(rand)
        // burns exactly 255 PRNG draws — see the matching replay branch in
        // cyclic-gpu-palette.ts. Any OTHER rand-receiving call still fails
        // the assertion below.
        expect(/const noise = createNoise2D\(rand\);/.test(masked)).toBe(true);
        masked = masked.replace(/const noise = createNoise2D\(rand\);/, '');
      }

      // Zero remaining mentions of the bare `rand` identifier — whether a
      // direct `rand()` call OR `rand` handed to some OTHER helper as an
      // argument. This is the blind spot pgen#4408 found: `\brand\(` cannot see
      // `createNoise2D(rand)` because there `rand` is followed by `)`, not
      // `(` — it is passed AS an argument, not called directly. A whole-word
      // scan catches both shapes uniformly.
      expect(masked.match(/\brand\b/g) ?? []).toHaveLength(0);
    },
  );
});
