import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { getOversampleCompensation, OVERSAMPLE_DIV, OVERSAMPLE_MUL } from '../../oversample.js';
import { patternRegistry } from '../index.js';
import { extendStatic20V3A1 } from '../registry/extend-static20-v3-a1.js';
import { extendStatic20V3A2 } from '../registry/extend-static20-v3-a2.js';
import { extendStatic20V3B1 } from '../registry/extend-static20-v3-b1.js';
import { extendStatic20V3B2 } from '../registry/extend-static20-v3-b2.js';
import { extendStatic20V3C1 } from '../registry/extend-static20-v3-c1.js';
import { extendStatic20V3C2 } from '../registry/extend-static20-v3-c2.js';
import { extendStatic20V3D1 } from '../registry/extend-static20-v3-d1.js';
import { extendStatic20V3D2 } from '../registry/extend-static20-v3-d2.js';

const NEW_SLUGS = [
  'varve-core-chronology', 'microplate-assay-array', 'loom-drawdown-draft',
  'opus-reticulatum-wall', 'dead-end-pruning-maze',
  'monkey-fist-cutaway', 'tablet-weaving-cards', 'involute-gear-construction',
  'weaire-phelan-cell-atlas', 'feather-barbule-zipper', 'poggendorff-occlusion-grid',
  'tensegrity-prism-array', 'talking-drum-lacing',
  'tongkonan-facade-panels', 'rusticated-arch-masonry', 'phenakistoscope-slits',
  'bastion-fort-plan', 'relay-ladder-logic',
  'cone-crack-section', 'stencil-bridge-letterforms',
] as const;

const BATCHES = [extendStatic20V3A1, extendStatic20V3A2, extendStatic20V3B1, extendStatic20V3B2,
  extendStatic20V3C1, extendStatic20V3C2, extendStatic20V3D1, extendStatic20V3D2];

const SCHEME: ColorScheme = {
  id: 'static20-v3-parity',
  name: 'Static 20 III parity',
  palette: ['#f4efe2', '#172536', '#b84235'],
};

function centerCropEdgeDensity(pattern: PatternGenerator, size: number, granularity: number): number {
  const cropSize = 400;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width: size,
    height: size,
    rand: createRandom(42),
    colorScheme: SCHEME,
    params: { granularity },
  });
  const offset = (size - cropSize) / 2;
  const pixels = ctx.getImageData(offset, offset, cropSize, cropSize).data;
  let edges = 0;
  for (let y = 0; y < cropSize; y += 1) {
    for (let x = 0; x < cropSize - 1; x += 1) {
      const left = (y * cropSize + x) * 4;
      const right = left + 4;
      const delta = Math.abs(pixels[left] - pixels[right])
        + Math.abs(pixels[left + 1] - pixels[right + 1])
        + Math.abs(pixels[left + 2] - pixels[right + 2]);
      if (delta > 60) edges += 1;
    }
  }
  return edges / (cropSize * (cropSize - 1));
}

describe('Static Patterns 20 III integration (#4224)', () => {
  it('registers the exact unique acceptance list once through the eight batches', () => {
    const batchSlugs = BATCHES.flat().map((pattern) => pattern.name);
    expect(NEW_SLUGS).toHaveLength(20);
    expect(new Set(NEW_SLUGS).size).toBe(20);
    expect(batchSlugs).toEqual(NEW_SLUGS);
    for (const slug of NEW_SLUGS) {
      expect(patternRegistry.filter((pattern) => pattern.name === slug)).toHaveLength(1);
    }
  });

  it('pins exact live totals and static metadata', () => {
    expect(patternRegistry).toHaveLength(2954);
    const staticPatterns = patternRegistry.filter((pattern) => !pattern.animatable);
    expect(staticPatterns).toHaveLength(1920);
    expect(patternRegistry.filter((pattern) => pattern.animatable)).toHaveLength(1034);
    const newPatterns = BATCHES.flat();
    expect(new Set(newPatterns.map((pattern) => pattern.displayName)).size).toBe(20);
    expect(new Set(newPatterns.map((pattern) => pattern.description)).size).toBe(20);
    for (const pattern of newPatterns) {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.paramDefs?.some((param) => param.key === 'granularity')).toBe(true);
      expect(pattern.name.length).toBeGreaterThan(0);
      expect(pattern.displayName.length).toBeGreaterThan(0);
      expect(pattern.description.length).toBeGreaterThan(0);
    }
  });

  it('preserves center-crop feature density under every explicit compensation law', () => {
    for (const pattern of BATCHES.flat()) {
      const direct = centerCropEdgeDensity(pattern, 400, 1);
      const law = getOversampleCompensation(pattern.name);
      const compensatedGranularity = law === OVERSAMPLE_MUL ? 3 : 1 / 3;
      const compensated = centerCropEdgeDensity(pattern, 1200, compensatedGranularity);
      const relativeError = Math.abs(compensated - direct) / direct;

      if (law === OVERSAMPLE_DIV) {
        // A1's sqrt(granularity) context expansion cannot be represented exactly
        // by the three-way API. DIV is the bounded approximation and must remain
        // materially closer than either NONE or MUL without changing its layout.
        const noneError = Math.abs(centerCropEdgeDensity(pattern, 1200, 1) - direct) / direct;
        const mulError = Math.abs(centerCropEdgeDensity(pattern, 1200, 3) - direct) / direct;
        expect(relativeError, `${pattern.name} DIV approximation`).toBeLessThan(0.2);
        expect(relativeError, `${pattern.name} DIV vs NONE`).toBeLessThan(noneError);
        expect(relativeError, `${pattern.name} DIV vs MUL`).toBeLessThan(mulError);
      } else {
        expect(law, `${pattern.name} law`).toBe(OVERSAMPLE_MUL);
        expect(relativeError, `${pattern.name} 400@g=1 vs 1200@g=3`).toBeLessThan(0.16);
      }
    }
  });
});
