import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  lissajousWeave,
  resolveLissajousRibbonGeometry,
} from '../lissajous-weave.js';

const THREE_SLOT_SCHEME: ColorScheme = {
  id: 'builtin:default',
  name: 'default',
  palette: ['#2d2d2d', '#b5524a', '#5ea85e'],
};

const CASES = [
  {
    slug: 'mac-gpu-a',
    params: { ribbons: 5, maxRatio: 3, lineWidth: 1, weavePhase: 0, granularity: 0.55, amplitude: 0.64, ribbonAlpha: 0.61 },
    ratios: [[2, 1], [2, 3], [1, 3], [3, 2], [1, 2]],
  },
  {
    slug: 'mac-gpu-b',
    params: { ribbons: 3, maxRatio: 7, lineWidth: 1.8, weavePhase: 0, granularity: 3.1, amplitude: 0.86, ribbonAlpha: 0.79 },
    ratios: [[1, 3], [5, 3], [1, 2]],
  },
] as const;

function options(params: Record<string, number>): PatternOptions {
  return {
    width: 400,
    height: 400,
    rand: createRandom(42),
    colorScheme: THREE_SLOT_SCHEME,
    params,
  };
}

describe('lissajous-weave #4742 seeded parity regression', () => {
  it.each(CASES)('$slug resolves distinct canonical full-curve topology', ({ params, ratios }) => {
    const curves = Array.from(
      { length: params.ribbons },
      (_, ri) => resolveLissajousRibbonGeometry(params.maxRatio, params.ribbons, ri),
    );

    expect(curves.map(({ ratio }) => [...ratio])).toEqual(ratios);
    expect(new Set(curves.map(({ basePhase }) => basePhase.toFixed(8))).size).toBe(params.ribbons);
    for (const curve of curves) {
      expect(curve.basePhase).toBeGreaterThanOrEqual(0);
      expect(curve.basePhase).toBeLessThan(Math.PI * 2);
      expect(Math.max(...curve.ratio)).toBeLessThanOrEqual(params.maxRatio);
    }
  });

  it('does not collapse ribbons for any selectable max-ratio pool', () => {
    for (let maxRatio = 3; maxRatio <= 9; maxRatio++) {
      const ratios = Array.from(
        { length: 6 },
        (_, ri) => resolveLissajousRibbonGeometry(maxRatio, 6, ri).ratio.join(':'),
      );
      expect(new Set(ratios).size, `maxRatio=${maxRatio}`).toBe(maxRatio === 3 ? 5 : 6);
    }
  });

  it.each(CASES)('$slug folds the canonical amplitude and Canvas-width stroke into GPU uniforms', ({ params }) => {
    const uniforms = lissajousWeave.gpu!.buildUniforms!(options(params));
    expect(uniforms).toMatchObject({
      u_ribbons: params.ribbons,
      u_maxRatio: params.maxRatio,
      u_ampScale: params.amplitude * params.granularity,
      u_lineWidth: Math.max(0.6, params.lineWidth * Math.sqrt(params.granularity)),
      u_ribbonAlpha: params.ribbonAlpha,
      u_weavePhase: 0,
    });
  });

  it('uses continuous sampled segments, mirrored geometry, and boundary-centered Canvas stroke coverage', async () => {
    const shader = await lissajousWeave.gpu!.loadFragSource();

    expect(shader).toContain('int target = (ri * 13 + maxR + ribbons) % usableCount;');
    expect(shader).toContain('(float(ri) + 1.0) * 0.61803398875');
    expect(shader).toContain('segmentDistance(fragCoord, prev, cp)');
    expect(shader).toContain('u_lineWidth * 0.5');
    expect(shader).toContain('float aa = max(fwidth(minD), 0.5);');
    expect(shader).toContain('smoothstep(hw - aa, hw + aa, minD)');
    expect(shader).not.toContain('smoothstep(0.0, hw, minD)');
    expect(shader).not.toContain('float hPair =');
    expect(shader).not.toContain('float hDelta =');
    expect(shader).not.toContain('distance(fragCoord, cp)');
  });

  it('keeps the three-slot palette cyclic across the reported three-ribbon case', () => {
    const strokeStyles: string[] = [];
    const contextStub = {
      fillStyle: '',
      strokeStyle: '',
      lineJoin: '',
      lineCap: '',
      lineWidth: 0,
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() { strokeStyles.push(contextStub.strokeStyle); },
    };
    const ctx = contextStub as unknown as CanvasRenderingContext2D;

    lissajousWeave.generate(ctx, options(CASES[1].params));

    expect(strokeStyles).toHaveLength(3);
    expect(strokeStyles[0]).not.toBe(strokeStyles[1]);
    expect(strokeStyles[2]).toBe(strokeStyles[0]);
    expect(strokeStyles.every((style) => style.endsWith(',0.79)'))).toBe(true);
  });
});
