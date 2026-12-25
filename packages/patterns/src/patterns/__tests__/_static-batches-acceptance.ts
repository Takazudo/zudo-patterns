import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { PATTERN_FAMILY_BY_NAME } from '../../families.js';
import { withOversampleCompensation } from '../../oversample.js';
import { patternRegistry } from '../index.js';

/**
 * The shared acceptance of a round of static, illustrated patterns: what every
 * registered pattern must hold beyond its own direct test. The catalog totals
 * are pinned in `registry-count.test.ts` and the older integration tests.
 */
export interface StaticBatchesAcceptance {
  batches: readonly { patterns: readonly PatternGenerator[]; slugs: readonly string[] }[];
  /** Family id → slugs. */
  families: Readonly<Record<string, readonly string[]>>;
  /** Lowest granularity → slugs. Below it the subject leaves the picture. */
  lowestGranularity: Readonly<Record<string, readonly string[]>>;
}

const SCHEME: ColorScheme = {
  id: 'static-batches-acceptance',
  name: 'Static batches acceptance',
  palette: ['#f4efe2', '#172536', '#b84235'],
};
/** Colour tweaks can clamp a palette until colours repeat or meet the background. */
const DEGENERATE_PALETTES = [
  ['#1a1b26', ...Array<string>(7).fill('#ffffff')],
  Array<string>(8).fill('#ffffff'),
  ['#ffffff', '#222222', ...Array<string>(6).fill('#cc4444')],
  ['#ffffff', '#222222'],
];
const PAPER = [0xf4, 0xef, 0xe2];
const VIEW = 400;

function context(width: number, height: number): CanvasRenderingContext2D {
  return createCanvas(width, height).getContext('2d') as unknown as CanvasRenderingContext2D;
}

/** What the renderer shows: a `scale`× canvas with the compensated options, cropped to its centre. */
function visiblePixels(pattern: PatternGenerator, scale: number): Uint8ClampedArray {
  const size = VIEW * scale;
  const ctx = context(size, size);
  const options = { width: size, height: size, rand: createRandom(42), colorScheme: SCHEME, params: { granularity: 1 } };
  pattern.generate(ctx, withOversampleCompensation(options, pattern.paramDefs ?? [], pattern.name, scale));
  const offset = (size - VIEW) / 2;
  return ctx.getImageData(offset, offset, VIEW, VIEW).data;
}

function edgeDensity(pixels: Uint8ClampedArray): number {
  let edges = 0;
  for (let y = 0; y < VIEW; y += 1) {
    for (let x = 0; x < VIEW - 1; x += 1) {
      const left = (y * VIEW + x) * 4;
      const delta = Math.abs(pixels[left] - pixels[left + 4])
        + Math.abs(pixels[left + 1] - pixels[left + 5])
        + Math.abs(pixels[left + 2] - pixels[left + 6]);
      if (delta > 60) edges += 1;
    }
  }
  return edges / (VIEW * (VIEW - 1));
}

export function describeStaticBatches(title: string, acceptance: StaticBatchesAcceptance): void {
  const added = acceptance.batches.flatMap((batch) => batch.patterns);
  const slugs = acceptance.batches.flatMap((batch) => batch.slugs);
  const cases = added.map((pattern) => [pattern.name, pattern] as const);

  describe(title, () => {
    it('registers the exact unique acceptance list once through its batches', () => {
      expect(acceptance.batches.map((batch) => batch.patterns.map((pattern) => pattern.name)))
        .toEqual(acceptance.batches.map((batch) => batch.slugs));
      expect(new Set(slugs).size).toBe(slugs.length);
      for (const slug of slugs) {
        expect(patternRegistry.filter((pattern) => pattern.name === slug), slug).toHaveLength(1);
      }
    });

    it('has static metadata with unique names and descriptions', () => {
      const names = patternRegistry.map((pattern) => pattern.displayName);
      for (const pattern of added) {
        expect(names.filter((name) => name === pattern.displayName), pattern.name).toHaveLength(1);
        expect(pattern.animatable, pattern.name).toBeUndefined();
        expect(pattern.gpu, pattern.name).toBeUndefined();
        expect(pattern.perfScore, pattern.name).toBeUndefined();
      }
      expect(new Set(added.map((pattern) => pattern.description)).size).toBe(added.length);
    });

    it('puts every pattern in its curated family', () => {
      expect(Object.values(acceptance.families).flat().sort()).toEqual([...slugs].sort());
      for (const [family, members] of Object.entries(acceptance.families)) {
        for (const slug of members) expect(PATTERN_FAMILY_BY_NAME[slug], slug).toBe(family);
      }
    });

    it('pins the lowest granularity of every pattern', () => {
      const lowest = new Map(added.map((pattern) => {
        const def = pattern.paramDefs?.find((param) => param.key === 'granularity');
        return [pattern.name, def?.type === 'slider' ? def.min : undefined];
      }));
      expect(Object.values(acceptance.lowestGranularity).flat().sort()).toEqual([...slugs].sort());
      for (const [min, members] of Object.entries(acceptance.lowestGranularity)) {
        for (const slug of members) expect(lowest.get(slug), slug).toBe(Number(min));
      }
    });

    it.each(cases)('%s keeps its feature density when the renderer oversamples', (_name, pattern) => {
      const direct = edgeDensity(visiblePixels(pattern, 1));
      const oversampled = edgeDensity(visiblePixels(pattern, 3));
      expect(Math.abs(oversampled - direct) / direct).toBeLessThan(0.16);
    });

    it.each(cases)('%s draws with repeated and missing palette colours', (_name, pattern) => {
      for (const palette of DEGENERATE_PALETTES) {
        const options = { width: 240, height: 160, rand: createRandom(7), colorScheme: { ...SCHEME, palette } };
        expect(() => pattern.generate(context(240, 160), options), palette.join(' ')).not.toThrow();
      }
    });

    // A seed can pick the low end of every slider at once; the subject must not leave the picture then.
    it.each(cases)('%s still shows its subject with every slider at its minimum', (_name, pattern) => {
      const params = Object.fromEntries(
        (pattern.paramDefs ?? []).filter((def) => def.type === 'slider').map((def) => [def.key, def.min]),
      );
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const ctx = context(300, 200);
        pattern.generate(ctx, { width: 300, height: 200, rand: createRandom(seed), colorScheme: SCHEME, params });
        const pixels = ctx.getImageData(0, 0, 300, 200).data;
        let drawn = 0;
        for (let at = 0; at < pixels.length; at += 4) {
          const distance = PAPER.reduce((sum, level, channel) => sum + Math.abs(pixels[at + channel] - level), 0);
          if (distance > 60) drawn += 1;
        }
        expect(drawn / (300 * 200), `seed ${seed}`).toBeGreaterThan(0.03);
      }
    });

    // A pattern may skip motifs that are too small to draw, but never all of them.
    it.each(cases)('%s still shows something in a small picture at high granularity', (_name, pattern) => {
      for (const seed of [1, 2]) {
        const ctx = context(120, 90);
        pattern.generate(ctx, { width: 120, height: 90, rand: createRandom(seed), colorScheme: SCHEME, params: { granularity: 4 } });
        const pixels = ctx.getImageData(0, 0, 120, 90).data;
        const counts = new Map<number, number>();
        for (let at = 0; at < pixels.length; at += 4) {
          const color = (pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2];
          counts.set(color, (counts.get(color) ?? 0) + 1);
        }
        const [ground] = [...counts].reduce((most, entry) => (entry[1] > most[1] ? entry : most));
        let drawn = 0;
        for (const [color, count] of counts) {
          const distance = [16, 8, 0].reduce((sum, shift) => sum + Math.abs(((color >> shift) & 255) - ((ground >> shift) & 255)), 0);
          if (distance > 60) drawn += count;
        }
        expect(drawn / (120 * 90), `seed ${seed}`).toBeGreaterThan(0.1);
      }
    });
  });
}
