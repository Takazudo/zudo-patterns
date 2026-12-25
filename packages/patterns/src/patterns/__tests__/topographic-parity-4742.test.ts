import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  hashString,
  type ColorScheme,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  resolveTopographicParityField,
  topographic,
} from '../topographic.js';

const SHORT_SCHEME: ColorScheme = {
  id: 'builtin:default',
  name: 'default',
  palette: ['#2d2d2d', '#b5524a', '#5ea85e'],
};

const CASES = [
  {
    slug: 'mac-gpu-a',
    params: { noiseScale: 0.012, contourLevels: 5, octaves: 3, contourOffsetX: 0, contourOffsetY: 0, colorRotation: 1, fbmGain: 0.45 },
  },
  {
    slug: 'mac-gpu-b',
    params: { noiseScale: 0.003, contourLevels: 21, octaves: 5, contourOffsetX: 0, contourOffsetY: 0, colorRotation: 3, fbmGain: 0.9 },
  },
] as const;

function options(slug: string, params: Record<string, number>): PatternOptions {
  return {
    width: 400,
    height: 400,
    rand: createRandom(hashString(slug)),
    colorScheme: SHORT_SCHEME,
    params,
  };
}

function countColorFamilies(slug: string, params: Record<string, number>): readonly [number, number] {
  const canvas = createCanvas(400, 400);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  topographic.generate(ctx, options(slug, params));
  const data = ctx.getImageData(0, 0, 400, 400).data;
  let red = 0;
  let green = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === 181 && data[i + 1] === 82 && data[i + 2] === 74) red += 1;
    if (data[i] === 94 && data[i + 1] === 168 && data[i + 2] === 94) green += 1;
  }
  return [red, green];
}

describe('topographic #4742 seeded CPU/GPU parity', () => {
  it.each(CASES)('$slug retains both short-palette contour families', ({ slug, params }) => {
    const [red, green] = countColorFamilies(slug, params);
    expect(red / (400 * 400)).toBeGreaterThan(0.002);
    expect(green / (400 * 400)).toBeGreaterThan(0.002);
  });

  it('uploads the host-resolved controls and the shared deterministic field origin', () => {
    const origins = CASES.map(({ slug, params }) => {
      const resolvedOptions = options(slug, params);
      const field = resolveTopographicParityField(resolvedOptions);
      const uniforms = topographic.gpu!.buildUniforms!(resolvedOptions);
      expect(uniforms).toMatchObject({
        u_noiseScale: params.noiseScale,
        u_contourLevels: params.contourLevels,
        u_octaves: params.octaves,
        u_contourOffsetX: params.contourOffsetX,
        u_contourOffsetY: params.contourOffsetY,
        u_colorRotation: params.colorRotation,
        u_fbmGain: params.fbmGain,
        u_noiseOffset: field.noiseOffset,
      });
      return field.noiseOffset;
    });
    expect(origins[0]).not.toEqual(origins[1]);
  });

  it('preserves cyclic noise-table replay and uses CPU neighbor crossings in GLSL', async () => {
    expect(topographic.cyclicReplay).toBe('noise2d');
    const shader = await topographic.gpu!.loadFragSource();
    expect(shader).toContain('float topographicFbm(vec2 p, int octaves)');
    expect(shader).toContain('valueNoise(p * frequency)');
    expect(shader).toContain('int levelRight = contourLevel(');
    expect(shader).toContain('int levelDown = contourLevel(');
    expect(shader).toContain('levelInt != levelRight || levelInt != levelDown');
    expect(shader).not.toContain('fwidth(level)');
    expect(shader).not.toContain('u_seed * 1234.5');
  });
});
