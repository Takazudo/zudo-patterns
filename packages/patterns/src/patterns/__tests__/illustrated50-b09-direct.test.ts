import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { asemicHandwritingLines } from '../asemic-handwriting-lines.js';
import { giantLetterCrops } from '../giant-letter-crops.js';
import { modularAlphabetBlocks } from '../modular-alphabet-blocks.js';
import { punctuationParade } from '../punctuation-parade.js';
import { illustrated50B09 } from '../registry/illustrated50-b09.js';
import { stripedNumeralLines } from '../striped-numeral-lines.js';

type ParamMap = Record<string, number>;

const PATTERNS = [
  giantLetterCrops,
  punctuationParade,
  stripedNumeralLines,
  modularAlphabetBlocks,
  asemicHandwritingLines,
] as const;

const CONTROLS: Record<string, string[]> = {
  'giant-letter-crops': ['letterScale', 'weight', 'overlap', 'granularity'],
  'punctuation-parade': ['markSize', 'weight', 'mix', 'granularity'],
  'striped-numeral-lines': ['numeralSize', 'lineCount', 'lineGap', 'granularity'],
  'modular-alphabet-blocks': ['blockSize', 'moduleGap', 'fillMix', 'granularity'],
  'asemic-handwriting-lines': ['lineHeight', 'slant', 'looseness', 'granularity'],
};

const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND: ColorScheme = { id: 'test:one', name: 'One foreground', palette: ['#161a26', '#f0bb58'] };

const defaultsOf = (pattern: PatternGenerator): ParamMap =>
  Object.fromEntries((pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]));

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  { params = defaultsOf(pattern) as ParamMap | undefined, scheme = FULL, seed = 42 } = {},
): { pixels: Buffer; draws: number } {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const random = createRandom(seed);
  let draws = 0;
  pattern.generate(ctx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: () => {
      draws++;
      return random();
    },
    colorScheme: scheme,
    params,
  });
  return { pixels: Buffer.from(ctx.getImageData(0, 0, width, height).data), draws };
}

function paintedShare(pixels: Buffer): number {
  let painted = 0;
  for (let i = 4; i < pixels.length; i += 4) if (pixels.readUInt32LE(i) !== pixels.readUInt32LE(i - 4)) painted++;
  return painted / (pixels.length / 4);
}

describe('illustrated50-b09 direct pattern contract', () => {
  it('exports the batch in issue order', () => {
    expect(illustrated50B09).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual(Object.keys(CONTROLS));
  });

  it.each(PATTERNS)('$name is a static pattern with its own controls and search words', (pattern) => {
    expect(pattern.animatable).toBeUndefined();
    expect(pattern.gpu).toBeUndefined();
    expect(pattern.perfScore).toBeUndefined();
    expect((pattern.paramDefs ?? []).map((def) => def.key)).toEqual(CONTROLS[pattern.name]);
    expect(pattern.displayName.length).toBeLessThanOrEqual(100);
    expect(pattern.description.length).toBeGreaterThan(40);
    expect(pattern.description.length).toBeLessThanOrEqual(300);
  });

  it.each(PATTERNS)('$name repeats for one seed and changes with another', (pattern) => {
    const first = render(pattern, 160, 90, { params: undefined }).pixels;
    expect(render(pattern, 160, 90, { params: undefined }).pixels.equals(first)).toBe(true);
    const scheme = ONE_FOREGROUND;
    expect(render(pattern, 160, 90, { scheme }).pixels.equals(render(pattern, 160, 90, { scheme, seed: 7 }).pixels)).toBe(false);
  });

  it.each(PATTERNS)('$name paints small, wide and one-foreground canvases', (pattern) => {
    for (const [width, height] of [[64, 64], [192, 100]]) {
      for (const scheme of [FULL, ONE_FOREGROUND]) {
        expect(paintedShare(render(pattern, width, height, { scheme }).pixels)).toBeGreaterThan(0.01);
      }
    }
  });

  it.each(PATTERNS)('$name responds to every control without shifting the random stream', (pattern) => {
    const defaults = defaultsOf(pattern);
    const baseline = render(pattern, 200, 120);
    for (const def of pattern.paramDefs ?? []) {
      const value = def.type === 'slider' ? def.max : def.defaultValue === 1 ? 2 : 1;
      const changed = render(pattern, 200, 120, { params: { ...defaults, [def.key]: value } });
      expect(changed.pixels.equals(baseline.pixels), def.key).toBe(false);
      expect(changed.draws, def.key).toBe(baseline.draws);
    }
  });
});
