import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, hashString, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { nami, resolveUneriNoiseOffset, resolveUneriLine, sampleUneriLine } from '../nami.js';

const params = {
  style: 2, cellSize: 90, density: 9, lineWidth: 2.5, scrollOffset: 0,
  waveAmplitude: 0.65, wavelengthRatio: 3.7,
};

function options(overrides: Record<string, number> = {}): PatternOptions {
  return {
    width: 400, height: 400,
    rand: createRandom(hashString('uneri-parity-6418-80')),
    colorScheme: { id: 'builtin:default', name: 'default', palette: ['#2d2d2d', '#b5524a', '#5ea85e'] },
    params: { ...params, ...overrides },
  };
}

describe('Uneri shared curve field (#6418)', () => {
  it('uploads the same field without reading the unavailable GPU PRNG', () => {
    const cpuOptions = options();
    const gpuOptions = { ...options(), rand: () => { throw new Error('GPU PRNG unavailable'); } };
    expect(nami.gpu!.buildUniforms!(gpuOptions).u_uneriNoiseOffset).toEqual(resolveUneriNoiseOffset(cpuOptions));
    const offset = resolveUneriNoiseOffset(cpuOptions);
    expect(resolveUneriNoiseOffset(options({ scrollOffset: -299.5, waveAmplitude: 1, lineWidth: 4, cellSize: 120 }))).toEqual(offset);
    expect(resolveUneriNoiseOffset(options({ density: 12 }))).not.toEqual(offset);
  });

  it('preserves fixed world-space vertices through fractional scrolling', () => {
    const record = (scrollOffset: number) => {
      const canvas = createCanvas(400, 400);
      const ctx = canvas.getContext('2d');
      const vertices: [number, number][] = [];
      const lineTo = ctx.lineTo.bind(ctx);
      ctx.lineTo = (x, y) => { vertices.push([x, y]); lineTo(x, y); };
      nami.generate(ctx as unknown as CanvasRenderingContext2D, options({ scrollOffset }));
      return vertices;
    };
    const still = record(0);
    const scrolled = record(-17.5);
    expect(still.length).toBeGreaterThan(0);
    expect(scrolled.every(([x]) => x % 2 === 0)).toBe(true);
    // Restrict to the first line so repeated x values cannot mask a phase jump.
    const firstLine = (vertices: [number, number][]) => vertices.slice(0, vertices.findIndex(([x], i) => i > 0 && x < vertices[i - 1]![0]));
    const byX = new Map(firstLine(still));
    const common = firstLine(scrolled).filter(([x]) => byX.has(x));
    expect(common.length).toBeGreaterThan(100);
    for (const [x, y] of common) expect(y).toBe(byX.get(x));
  });

  it('retains both visible short-palette families in the frozen Uneri fixture', () => {
    const canvas = createCanvas(400, 400);
    const ctx = canvas.getContext('2d');
    nami.generate(ctx as unknown as CanvasRenderingContext2D, options());
    const data = ctx.getImageData(0, 0, 400, 400).data;
    let red = 0;
    let green = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! - data[i + 1]! > 30) red++;
      if (data[i + 1]! - data[i]! > 30) green++;
    }
    expect(red / (400 * 400)).toBeGreaterThan(0.002);
    expect(green / (400 * 400)).toBeGreaterThan(0.002);
  });

  it('keeps legal extreme curves inside the shader candidate neighborhood', () => {
    for (const cellSize of [20, 120]) for (const density of [3, 12]) {
      const offset = resolveUneriNoiseOffset(options({ density }));
      const spacing = cellSize / density;
      for (const amplitude of [0.1, 1]) for (const index of [0, 1, 121, 241]) {
        const baseY = index * spacing - spacing;
        const line = resolveUneriLine(index, baseY, cellSize, amplitude, offset);
        for (let x = -300; x <= 700; x += 10) {
          const y = sampleUneriLine(line, x, offset);
          expect(Number.isFinite(y)).toBe(true);
          expect(Math.abs(y - baseY)).toBeLessThanOrEqual(cellSize * amplitude + 0.001);
          // Include the maximum 2px stroke radius and a 1px AA fringe.
          for (const fringe of [-3, 3]) {
            const center = Math.round((y + fringe + spacing) / spacing);
            expect(Math.abs(index - center)).toBeLessThanOrEqual(16);
          }
        }
      }
    }
  });

  it('uses the shared field and ordered, slope-aware strokes in GLSL', async () => {
    const shader = (await nami.gpu!.loadFragSource()).split('//   UNERI (style 2)')[1]!;
    expect(shader).toContain('valueNoise');
    expect(shader).toContain('uneriAmplitudeNoise');
    expect(shader).toContain('clamp(dot(vec2(fx, fy) - a, ab) / dot(ab, ab), 0.0, 1.0)');
    expect(shader).toContain('segment < 5');
    expect(shader).toContain('result = mix(result, paletteRGB(colorIndex + 1), alpha);');
    expect(shader).not.toContain('nearestI');
    expect(shader).not.toContain('simplexNoise2D');
    expect(shader).not.toContain('periodicNoise1D');
  });
});
