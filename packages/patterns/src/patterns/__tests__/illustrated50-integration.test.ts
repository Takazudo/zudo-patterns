import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { PATTERN_FAMILIES, PATTERN_FAMILY_BY_NAME } from '../../families.js';
import { withOversampleCompensation } from '../../oversample.js';
import { patternRegistry } from '../index.js';
import { illustrated50B01 } from '../registry/illustrated50-b01.js';
import { illustrated50B02 } from '../registry/illustrated50-b02.js';
import { illustrated50B03 } from '../registry/illustrated50-b03.js';
import { illustrated50B04 } from '../registry/illustrated50-b04.js';
import { illustrated50B05 } from '../registry/illustrated50-b05.js';
import { illustrated50B06 } from '../registry/illustrated50-b06.js';
import { illustrated50B07 } from '../registry/illustrated50-b07.js';
import { illustrated50B08 } from '../registry/illustrated50-b08.js';
import { illustrated50B09 } from '../registry/illustrated50-b09.js';
import { illustrated50B10 } from '../registry/illustrated50-b10.js';

const BATCH_SLUGS = [
  ['sumi-brush-sweeps', 'dry-brush-plaid', 'ink-splatter-bursts', 'enso-brush-rings', 'gouache-dab-foliage'],
  ['crayon-scribble-blocks', 'chalkboard-doodles', 'one-line-faces', 'pencil-hatch-patches', 'marker-swipe-overlaps'],
  ['organic-cutout-fronds', 'torn-paper-strips', 'washi-tape-collage', 'origami-crane-toss', 'sticker-sheet-peel'],
  ['wildflower-meadow', 'ditsy-floral-toss', 'eucalyptus-garlands', 'mushroom-forest-floor', 'poppy-field-layers'],
  ['swallow-flock-arcs', 'sardine-school-swirl', 'napping-cat-loaves', 'jellyfish-lanterns', 'moth-specimen-board'],
  ['citrus-slice-toss', 'sushi-counter-rows', 'wrapped-candy-toss', 'vegetable-crosscuts', 'coffee-ring-stains'],
  ['night-window-facade', 'hillside-rooftop-town', 'umbrella-crossing', 'sailboat-regatta', 'puffy-cloud-stack'],
  ['stationery-flatlay', 'postage-stamp-sheet', 'cassette-mixtape-grid', 'pixel-creature-parade', 'jigsaw-puzzle-pieces'],
  ['giant-letter-crops', 'punctuation-parade', 'striped-numeral-lines', 'modular-alphabet-blocks', 'asemic-handwriting-lines'],
  ['corner-blob-bloom', 'sprig-wreath-frame', 'oversized-arc-overlap', 'shape-pile-bottom', 'grainy-gradient-orbs'],
];
const BATCHES = [illustrated50B01, illustrated50B02, illustrated50B03, illustrated50B04, illustrated50B05,
  illustrated50B06, illustrated50B07, illustrated50B08, illustrated50B09, illustrated50B10];
const BATCH_FAMILIES = ['hand-drawn-collage', 'hand-drawn-collage', 'hand-drawn-collage', 'nature-animal', 'nature-animal',
  'illustrated-everyday', 'illustrated-everyday', 'illustrated-everyday', 'art-movements-retro', 'foundations'];

/** Lowest granularity, by how sparse the drawing is: below it the subject leaves the picture. */
const LOWEST_GRANULARITY: Readonly<Record<string, readonly string[]>> = {
  '0.6': [
    'dry-brush-plaid', 'pencil-hatch-patches', 'ditsy-floral-toss', 'mushroom-forest-floor', 'poppy-field-layers',
    'wildflower-meadow', 'napping-cat-loaves', 'sardine-school-swirl', 'sushi-counter-rows', 'hillside-rooftop-town',
    'cassette-mixtape-grid', 'jigsaw-puzzle-pieces', 'pixel-creature-parade', 'postage-stamp-sheet',
    'corner-blob-bloom', 'grainy-gradient-orbs', 'oversized-arc-overlap', 'sprig-wreath-frame',
  ],
  '0.7': [
    'marker-swipe-overlaps', 'sticker-sheet-peel', 'torn-paper-strips', 'washi-tape-collage', 'jellyfish-lanterns',
    'moth-specimen-board', 'citrus-slice-toss', 'coffee-ring-stains', 'vegetable-crosscuts', 'wrapped-candy-toss',
    'night-window-facade', 'puffy-cloud-stack', 'umbrella-crossing', 'stationery-flatlay', 'striped-numeral-lines',
  ],
  '0.8': [
    'enso-brush-rings', 'gouache-dab-foliage', 'ink-splatter-bursts', 'sumi-brush-sweeps', 'chalkboard-doodles',
    'crayon-scribble-blocks', 'origami-crane-toss', 'eucalyptus-garlands', 'sailboat-regatta',
    'modular-alphabet-blocks', 'shape-pile-bottom',
  ],
  '0.9': [
    'one-line-faces', 'organic-cutout-fronds', 'asemic-handwriting-lines', 'giant-letter-crops', 'punctuation-parade',
  ],
  '1': [
    'swallow-flock-arcs',
  ],
};

const SCHEME: ColorScheme = {
  id: 'illustrated50-parity',
  name: 'Illustrated 50 parity',
  palette: ['#f4efe2', '#172536', '#b84235'],
};
const VIEW = 400;

/** What the renderer shows: a `scale`× canvas with the compensated options, cropped to its centre. */
function visiblePixels(pattern: PatternGenerator, scale: number): Uint8ClampedArray {
  const size = VIEW * scale;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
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

describe('Illustrated Patterns 50 integration (#6847)', () => {
  it('registers the exact unique acceptance list once through the ten batches', () => {
    expect(BATCHES.map((batch) => batch.map((pattern) => pattern.name))).toEqual(BATCH_SLUGS);
    const slugs = BATCH_SLUGS.flat();
    expect(new Set(slugs).size).toBe(50);
    for (const slug of slugs) {
      expect(patternRegistry.filter((pattern) => pattern.name === slug)).toHaveLength(1);
    }
  });

  it('pins exact live totals and static metadata', () => {
    expect(patternRegistry).toHaveLength(2954);
    expect(patternRegistry.filter((pattern) => !pattern.animatable)).toHaveLength(1920);
    expect(patternRegistry.filter((pattern) => pattern.animatable)).toHaveLength(1034);
    const added = BATCHES.flat();
    expect(new Set(added.map((pattern) => pattern.displayName)).size).toBe(50);
    expect(new Set(added.map((pattern) => pattern.description)).size).toBe(50);
    for (const pattern of added) {
      expect(pattern.animatable, pattern.name).toBeUndefined();
      expect(pattern.gpu, pattern.name).toBeUndefined();
      expect(pattern.perfScore, pattern.name).toBeUndefined();
      expect(pattern.paramDefs?.some((param) => param.key === 'granularity'), pattern.name).toBe(true);
    }
  });

  it('puts every batch in its curated family', () => {
    expect(PATTERN_FAMILIES).toHaveLength(38);
    BATCH_SLUGS.forEach((slugs, batch) => {
      for (const slug of slugs) expect(PATTERN_FAMILY_BY_NAME[slug], slug).toBe(BATCH_FAMILIES[batch]);
    });
  });

  it.each(BATCHES.flat().map((pattern) => [pattern.name, pattern] as const))(
    '%s keeps its feature density when the renderer oversamples',
    (_name, pattern) => {
      const direct = edgeDensity(visiblePixels(pattern, 1));
      const oversampled = edgeDensity(visiblePixels(pattern, 3));
      expect(Math.abs(oversampled - direct) / direct).toBeLessThan(0.16);
    },
  );

  // Colour tweaks can clamp a palette until colours repeat or meet the background.
  it.each([
    ['one repeated foreground', ['#1a1b26', ...Array<string>(7).fill('#ffffff')]],
    ['foregrounds equal to the background', Array<string>(8).fill('#ffffff')],
    ['two foregrounds, one repeated', ['#ffffff', '#222222', ...Array<string>(6).fill('#cc4444')]],
    ['a single foreground', ['#ffffff', '#222222']],
  ])('draws all fifty with %s', (_name, palette) => {
    for (const pattern of BATCHES.flat()) {
      const canvas = createCanvas(240, 160);
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      const options = { width: 240, height: 160, rand: createRandom(7), colorScheme: { ...SCHEME, palette } };
      expect(() => pattern.generate(ctx, options), pattern.name).not.toThrow();
    }
  });

  it('pins the lowest granularity of every pattern', () => {
    const lowest = new Map(BATCHES.flat().map((pattern) => {
      const def = pattern.paramDefs?.find((param) => param.key === 'granularity');
      return [pattern.name, def?.type === 'slider' ? def.min : undefined];
    }));
    expect(Object.values(LOWEST_GRANULARITY).flat()).toHaveLength(50);
    for (const [min, slugs] of Object.entries(LOWEST_GRANULARITY)) {
      for (const slug of slugs) expect(lowest.get(slug), slug).toBe(Number(min));
    }
  });

  // A seed can pick the low end of every slider at once; the subject must not leave the picture then.
  it.each(BATCHES.flat().map((pattern) => [pattern.name, pattern] as const))(
    '%s still shows its subject with every slider at its minimum',
    (_name, pattern) => {
      const params = Object.fromEntries(
        (pattern.paramDefs ?? []).filter((def) => def.type === 'slider').map((def) => [def.key, def.min]),
      );
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const canvas = createCanvas(300, 200);
        const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
        pattern.generate(ctx, { width: 300, height: 200, rand: createRandom(seed), colorScheme: SCHEME, params });
        const pixels = ctx.getImageData(0, 0, 300, 200).data;
        let drawn = 0;
        for (let at = 0; at < pixels.length; at += 4) {
          const distance = Math.abs(pixels[at] - 0xf4) + Math.abs(pixels[at + 1] - 0xef) + Math.abs(pixels[at + 2] - 0xe2);
          if (distance > 60) drawn += 1;
        }
        expect(drawn / (300 * 200), `seed ${seed}`).toBeGreaterThan(0.03);
      }
    },
  );
});
