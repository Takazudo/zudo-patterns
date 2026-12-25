import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cornerBlobBloom } from '../corner-blob-bloom.js';
import { grainyGradientOrbs } from '../grainy-gradient-orbs.js';
import { oversizedArcOverlap } from '../oversized-arc-overlap.js';
import { illustrated50B10 } from '../registry/illustrated50-b10.js';
import { shapePileBottom } from '../shape-pile-bottom.js';
import { sprigWreathFrame } from '../sprig-wreath-frame.js';

type ParamMap = Record<string, number>;

const PATTERNS = [
  cornerBlobBloom,
  sprigWreathFrame,
  oversizedArcOverlap,
  shapePileBottom,
  grainyGradientOrbs,
] as const;

const CONTROLS: Record<string, string[]> = {
  'corner-blob-bloom': ['quietArea', 'reach', 'layers', 'granularity'],
  'sprig-wreath-frame': ['quietArea', 'frameDepth', 'sprigMix', 'granularity'],
  'oversized-arc-overlap': ['quietArea', 'arcWidth', 'arcCount', 'granularity'],
  'shape-pile-bottom': ['quietArea', 'pileHeight', 'shapeMix', 'granularity'],
  'grainy-gradient-orbs': ['quietArea', 'orbSize', 'grain', 'granularity'],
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

describe('illustrated50-b10 direct pattern contract', () => {
  it('exports the batch in issue order', () => {
    expect(illustrated50B10).toEqual(PATTERNS);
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

  /** Share of a region (in canvas fractions) that is still plain background. */
  function openShare(pattern: PatternGenerator, quietArea: number, [x0, y0, x1, y1]: number[], seed: number): number {
    const [width, height] = [240, 126];
    const { pixels } = render(pattern, width, height, { params: { ...defaultsOf(pattern), quietArea }, seed });
    let open = 0;
    let total = 0;
    for (let y = Math.floor(y0 * height); y < y1 * height; y++) {
      for (let x = Math.floor(x0 * width); x < x1 * width; x++) {
        const i = (y * width + x) * 4;
        total++;
        if (pixels[i] === 0xf7 && pixels[i + 1] === 0xf1 && pixels[i + 2] === 0xe5) open++;
      }
    }
    return open / total;
  }

  const LEFT = [0, 0, 0.42, 1];
  const RIGHT = [0.58, 0, 1, 1];
  const TOP = [0, 0, 1, 0.42];
  const BOTTOM = [0, 0.58, 1, 1];
  it.each([
    { pattern: cornerBlobBloom, regions: [[0.3, 0.3, 0.7, 0.7], [0, 0, 0.45, 0.4], [0.55, 0, 1, 0.4], [0, 0.6, 0.45, 1], [0.55, 0.6, 1, 1]] },
    { pattern: oversizedArcOverlap, regions: [LEFT, RIGHT, TOP, BOTTOM] },
    { pattern: grainyGradientOrbs, regions: [LEFT, RIGHT, TOP, BOTTOM] },
    { pattern: shapePileBottom, regions: [TOP, [0, 0, 0.4, 0.6], [0.6, 0, 1, 0.6], [0.3, 0, 0.7, 0.6]] },
    { pattern: sprigWreathFrame, regions: [[0.25, 0.25, 0.75, 0.75], [0.12, 0.25, 0.7, 0.75], [0.3, 0.25, 0.88, 0.75], [0.25, 0.15, 0.75, 0.7], [0.25, 0.3, 0.75, 0.85]] },
  ])('$pattern.name keeps the chosen quiet area open', ({ pattern, regions }) => {
    regions.forEach((region, quietArea) => {
      for (const seed of [1, 42, 4976]) {
        expect(openShare(pattern, quietArea, region, seed), `option ${quietArea}, seed ${seed}`).toBeGreaterThan(0.85);
      }
    });
  });
});
