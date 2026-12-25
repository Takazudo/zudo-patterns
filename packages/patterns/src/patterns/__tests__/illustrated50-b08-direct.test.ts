import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cassetteMixtapeGrid } from '../cassette-mixtape-grid.js';
import { jigsawPuzzlePieces } from '../jigsaw-puzzle-pieces.js';
import { pixelCreatureParade } from '../pixel-creature-parade.js';
import { postageStampSheet } from '../postage-stamp-sheet.js';
import { stationeryFlatlay } from '../stationery-flatlay.js';
import { illustrated50B08 } from '../registry/illustrated50-b08.js';

type ParamMap = Record<string, number>;

const PATTERNS = [
  stationeryFlatlay,
  postageStampSheet,
  cassetteMixtapeGrid,
  pixelCreatureParade,
  jigsawPuzzlePieces,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'stationery-flatlay': { itemSize: 1, varietyMix: 1, neatness: 0.95, granularity: 1 },
  'postage-stamp-sheet': { stampSize: 21, sceneMix: 1, postmarks: 0.18, granularity: 1 },
  'cassette-mixtape-grid': { tapeSize: 36, labelMix: 1, tapeWound: 0.4, granularity: 1 },
  'pixel-creature-parade': { creatureSize: 26, gridCells: 13, symmetryBreaks: 0.4, granularity: 1 },
  'jigsaw-puzzle-pieces': { pieceSize: 23, tabShape: 0.7, missingRatio: 0.2, granularity: 1 },
};

const PALETTES = {
  light: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
  dark: ['#14161f', '#f2c14e', '#5bc0be', '#f0776c', '#a58bea', '#8fd18a', '#f4ead5', '#4a7fd0'],
  threeColours: ['#172033', '#f0bb58', '#55c7d8'],
  oneForeground: ['#f7f1e5', '#23395b'],
  oneForegroundOnDark: ['#161a26', '#f0bb58'],
};

interface RenderInput {
  width?: number;
  height?: number;
  params?: ParamMap;
  palette?: string[];
  seed?: number;
  onDraw?: () => void;
}

function render(pattern: PatternGenerator, input: RenderInput = {}): Buffer {
  const { width = 240, height = 160, params, palette = PALETTES.light, seed = 6853, onDraw } = input;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const random = createRandom(seed);
  pattern.generate(ctx, {
    width,
    height,
    rand: () => {
      onDraw?.();
      return random();
    },
    colorScheme: { id: 'test:palette', name: 'Test palette', palette },
    ...(params ? { params: { ...params } } : {}),
  });
  return Buffer.from(ctx.getImageData(0, 0, width, height).data);
}

function differingShare(a: Buffer, b: Buffer): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (delta > 8) changed++;
  }
  return changed / (a.length / 4);
}

describe('illustrated50-b08 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(illustrated50B08).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'stationery-flatlay',
      'postage-stamp-sheet',
      'cassette-mixtape-grid',
      'pixel-creature-parade',
      'jigsaw-puzzle-pieces',
    ]);
  });

  it.each(PATTERNS)('$name is a static pattern with searchable text', (pattern) => {
    expect(pattern.animatable).toBeUndefined();
    expect(pattern.gpu).toBeUndefined();
    expect(pattern.perfScore).toBeUndefined();
    expect(pattern.schemeMode).toBeUndefined();
    expect(pattern.displayName.length).toBeLessThanOrEqual(100);
    expect(pattern.description.length).toBeGreaterThan(40);
    expect(pattern.description.length).toBeLessThanOrEqual(300);
  });

  it.each(PATTERNS)('$name keeps its control defaults and the canonical granularity', (pattern) => {
    const defs = pattern.paramDefs ?? [];
    expect(Object.fromEntries(defs.map((def) => [def.key, def.defaultValue]))).toEqual(DEFAULTS[pattern.name]);
    expect(defs.find((def) => def.key === 'granularity')).toMatchObject({ max: 5, step: 0.05, granularity: true });
  });

  it.each(PATTERNS)('$name repeats itself for one seed and changes its layout for another', (pattern) => {
    const params = DEFAULTS[pattern.name];
    const palette = PALETTES.oneForeground;
    expect(render(pattern).equals(render(pattern))).toBe(true);
    const first = render(pattern, { params, palette });
    expect(differingShare(first, render(pattern, { params, palette, seed: 6854 }))).toBeGreaterThan(0.05);
  });

  it.each(PATTERNS)('$name draws a real picture in every palette and shape', (pattern) => {
    for (const [label, palette] of Object.entries(PALETTES)) {
      for (const [width, height] of [[240, 126], [160, 160], [90, 160], [64, 64]]) {
        const pixels = render(pattern, { width, height, palette, params: DEFAULTS[pattern.name] });
        const counts = new Map<number, number>();
        for (let i = 0; i < pixels.length; i += 4) {
          expect(pixels[i + 3]).toBe(255);
          const key = pixels.readUInt32BE(i);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const flat = Math.max(...counts.values()) / (width * height);
        expect(flat, `${label} ${width}x${height}`).toBeLessThan(0.95);
      }
    }
  });

  it.each(PATTERNS)('$name shows every control and keeps its random draws', (pattern) => {
    const params = DEFAULTS[pattern.name];
    const count = (values: ParamMap) => {
      let draws = 0;
      const pixels = render(pattern, { params: values, onDraw: () => draws++ });
      return { draws, pixels };
    };
    const baseline = count(params);
    for (const def of pattern.paramDefs ?? []) {
      if (def.type !== 'slider') throw new Error(`${def.key} is not a slider`);
      const ends = [def.min, def.max].map((value) => count({ ...params, [def.key]: value }));
      const effect = Math.max(...ends.map(({ pixels }) => differingShare(baseline.pixels, pixels)));
      expect(effect, def.key).toBeGreaterThan(0.005);
      for (const { draws } of ends) expect(draws, def.key).toBe(baseline.draws);
    }
  });
});
