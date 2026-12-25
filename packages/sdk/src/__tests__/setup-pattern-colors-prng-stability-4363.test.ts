// design-token-lint-ignore-file -- test fixtures use raw hex palettes as plain data.
/**
 * pgen#4363 — THE PRNG regression pin.
 *
 * `setupPatternColors` calls `shuffleArray(options.colorScheme.palette.slice(1),
 * options.rand)`, and `shuffleArray` is Fisher-Yates consuming exactly
 * `length - 1` `rand()` draws (`packages/sdk/src/array-utils.ts`). So the
 * palette LENGTH is directly observable in the PRNG stream:
 *
 *   | palette                        | slice(1) len | rand() draws |
 *   |--------------------------------|--------------|--------------|
 *   | `[bg, a, b]`                   | 2            | 1            |
 *   | `[bg,a,b,bg,a,b,bg,a]` (8-slot)| 7            | 6            |
 *
 * If the palette cap introduced by pgen#4363 were implemented as a *normalize to
 * 8* (materializing `palette[i % len]` into 8 slots) instead of a *cap*, a
 * 3-color scheme would burn 5 extra draws here and every subsequent draw in
 * the pattern — seedPhase, randomized params, particle positions — would
 * shift. Every short-palette CPU render would change, and the background
 * color would additionally be shuffled into the foreground set.
 *
 * The expected values below were captured by running this exact setup against
 * the pre-change parent commit (`38097918c`). They are baselines, not
 * derived — do not "fix" a failure here by re-recording them. A failure means
 * the PRNG stream moved.
 *
 * ## What this test is NOT
 *
 * It is a **characterization pin against a hypothetical wrong implementation**,
 * not a regression test for pgen#4363's actual wiring. pgen#4363 never touched
 * `setupPatternColors`, `shuffleArray` or `seeded-random`, so this file passes
 * unchanged on the pre-pgen#4363 branch too. A green run here is evidence the
 * invariant still holds — NOT evidence the cap is wired up correctly.
 *
 * The cap wiring itself is covered by
 * `packages/pattern-gen-viewer/src/utils/__tests__/generate-on-canvas-palette-cap-4363.test.ts`
 * and the source-boundary guards in `test/palette-cap-render-boundaries-4363.test.ts`,
 * both of which DO fail when pgen#4363 is reverted.
 */
import { describe, expect, it } from 'vitest';
import { createRandom } from '../index.js';
import type { ColorScheme, PatternOptions, SchemeId } from '../index.js';
import { setupPatternColors } from '../setup.js';

const SEED = 123456;

function makePalette(length: number): string[] {
  return Array.from({ length }, (_, i) => {
    const byte = ((i + 1) * 16) % 256;
    const hex = byte.toString(16).padStart(2, '0');
    return `#${hex}${hex}${hex}`;
  });
}

function makeScheme(palette: string[]): ColorScheme {
  return { id: 'builtin:test' as SchemeId, name: 'test', palette };
}

/** Run `setupPatternColors`, then draw the very next `rand()` off the stream. */
function runSetup(len: number): {
  bg: string;
  fgColors: string[];
  nextRand: number;
} {
  const rand = createRandom(SEED);
  const options = {
    width: 100,
    height: 100,
    rand,
    colorScheme: makeScheme(makePalette(len)),
  } as PatternOptions;
  const { bg, fgColors } = setupPatternColors(options);
  return { bg, fgColors, nextRand: rand() };
}

/** Baselines captured at parent commit 38097918c, before pgen#4363's cap landed. */
const BASELINE: Record<number, { fgColors: string[]; nextRand: number }> = {
  2: { fgColors: ['#202020'], nextRand: 0.38233304349705577 },
  3: { fgColors: ['#303030', '#202020'], nextRand: 0.7972629074938595 },
  5: {
    fgColors: ['#202020', '#505050', '#404040', '#303030'],
    nextRand: 0.16001168475486338,
  },
  8: {
    fgColors: [
      '#303030',
      '#808080',
      '#505050',
      '#202020',
      '#707070',
      '#606060',
      '#404040',
    ],
    nextRand: 0.4750134914647788,
  },
};

describe('setupPatternColors — PRNG stream is unchanged by #4363', () => {
  it('THE critical case: a 3-color scheme draws the same next rand() as before', () => {
    const { nextRand } = runSetup(3);
    // Captured pre-change. A materialized 8-slot palette would consume 5 extra
    // Fisher-Yates draws and land on a completely different value here.
    expect(nextRand).toBe(0.7972629074938595);
  });

  it.each([2, 3, 5, 8])(
    'length-%i scheme: bg, fgColors and the next rand() all match the pre-change baseline',
    (len) => {
      const { bg, fgColors, nextRand } = runSetup(len);
      expect(bg).toBe('#101010');
      expect(fgColors).toEqual(BASELINE[len].fgColors);
      expect(nextRand).toBe(BASELINE[len].nextRand);
    },
  );

  it.each([2, 3, 5, 8])(
    'length-%i scheme yields exactly len-1 foreground colors (no materialization)',
    (len) => {
      expect(runSetup(len).fgColors).toHaveLength(len - 1);
    },
  );

  it('never shuffles the background color into the foreground set', () => {
    // palette[0] is the bg. A modulo-wrapped 8-slot array would repeat it into
    // slots 3/6 for a 3-color palette, so it WOULD appear in fgColors.
    for (const len of [2, 3, 5, 8]) {
      const { bg, fgColors } = runSetup(len);
      expect(fgColors).not.toContain(bg);
    }
  });

  it('consumes exactly palette.length - 2 draws', () => {
    // Independent proof of the draw count, derived rather than recorded:
    // shuffleArray consumes `arr.length - 1` draws over `palette.slice(1)`,
    // i.e. `palette.length - 2`. Advance a fresh stream by that many and it
    // must land on exactly the value setupPatternColors leaves behind.
    for (const len of [2, 3, 5, 8]) {
      const rand = createRandom(SEED);
      for (let i = 0; i < len - 2; i += 1) rand();
      expect(rand()).toBe(BASELINE[len].nextRand);
    }
  });
});
