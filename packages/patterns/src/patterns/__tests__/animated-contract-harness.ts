import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../index.js';
import { GLSL_CONFIRM_PATTERN_NAMES } from './animated-contract-manifest.js';

class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const SEED = 42;
const SCHEME: ColorScheme = {
  id: 'builtin:test',
  name: 'animated contract',
  palette: [
    '#1a1a2e', '#e94560', '#0f3460', '#533483',
    '#f5a623', '#2ecc71', '#3498db', '#e74c3c',
  ],
};
const CONFIRM_NAMES = new Set<string>(GLSL_CONFIRM_PATTERN_NAMES);
const DURATION_6000_NAMES = new Set([
  'aurora-borealis-waves',
  'bioluminescent-tide',
  'cosmic-dust-vortex',
  'nebula-veil-drift',
  'solar-flare-corona',
]);
const EXACT_TIERS = new Map<string, 'medium' | 'high'>([
  ['aurora', 'medium'],
  ['caustics', 'medium'],
  ['firefly-drift', 'medium'],
  ['labyrinth', 'medium'],
  ['lissajous-weave', 'medium'],
  ['mandala', 'medium'],
  ['petal-fall', 'medium'],
  ['ripple-grid', 'medium'],
  ['voronoi-cells', 'medium'],
  ['phyllotaxis', 'high'],
  ['rm-infinite-columns', 'high'],
  ['rm-metaballs3d', 'high'],
  ['rm-morph-primitive', 'high'],
  ['rm-rounded-cube', 'high'],
  ['rm-torus-knot', 'high'],
]);
const SMALL_RENDER_NAMES = new Set([
  'confetti-fall-drift', 'dot-blink-sequence', 'dot-firefly-twinkle',
  'dot-pulse-breathe', 'dot-ring-breath', 'grid-glint-shimmer-wave',
  'grid-wipe-fade-sweep', 'jitter-scatter-dots', 'lattice-dash-marquee',
  'lattice-node-flash-pulse', 'lattice-ripple-undulate',
  'lattice-scanbeam-sweep', 'lattice-trace-reveal', 'mesh-grid-breath-pulse',
  'noise-contours', 'orbit-cluster-swirl', 'plasma', 'ribbon-bands',
]);
const GRANULARITY_UNIFORM_NAMES = new Set([
  'interference-dots', 'kaleidoscope', 'lissajous-weave', 'noise-contours',
  'phyllotaxis', 'plasma', 'truchet-flow',
]);
const GRANULARITY_RENDER_EXTRAS: Record<string, ParamMap> = {
  'lattice-trace-reveal': { revealPhase: 1 },
  'retro-road': { roadScroll: 0.25 },
};
const FOREGROUND_RENDER_EXTRAS: Record<string, ParamMap> = {
  'lattice-trace-reveal': { revealPhase: 1 },
};
const SHADER_SUBSTRING_EXPECTATIONS: Record<string, readonly string[]> = {
  'crystal-cracks': ['voronoiF1F2'],
  kaleidoscope: ['uniform float u_sectors;', 'uniform float u_fieldScale;'],
  plasma: ['u_resolution', 'outColor', 'paletteRGB'],
};
const MOTION_RENDER_CASES: Record<string, [ParamMap, ParamMap]> = {
  'arrow-stream-flow': [{ flowPhase: 0 }, { flowPhase: 0.5 }],
  'checker-dot-blink': [{ blinkPhase: 0 }, { blinkPhase: Math.PI }],
  'chevron-ripple-cascade': [{ ripplePhase: 0 }, { ripplePhase: 2 }],
  'crystal-cracks': [{ edgePhase: 0 }, { edgePhase: 1.5 }],
  'dot-color-cycle-grid': [{ cyclePhase: 0 }, { cyclePhase: 3 }],
  'flame-stitch-pulse-glow': [{ pulsePhase: 0 }, { pulsePhase: 2 }],
  'herringbone-shift-weave': [{ weavePhase: 0 }, { weavePhase: 2 }],
  'noise-contours': [{ thresholdPhase: 0 }, { thresholdPhase: Math.PI }],
  'radial-dot-ripple-pulse': [{ ripplePhase: 0 }, { ripplePhase: Math.PI }],
  'scatter-dot-twinkle-wave': [{ twinklePhase: 0 }, { twinklePhase: Math.PI }],
  'wandering-dot-drift': [{ driftPhase: 0 }, { driftPhase: Math.PI }],
  'zigzag-marching-vee': [{ marchPhase: 0 }, { marchPhase: 2 }],
};

type ParamMap = Record<string, number>;

interface RenderParityCase {
  size: number;
  defaults: ParamMap;
  changes?: Array<[ParamMap, ParamMap]>;
}

const RENDER_PARITY_CASES: Record<string, RenderParityCase> = {
  'parallax-confetti': { size: 400, defaults: { shardScale: 1, depthSpread: 0.75 }, changes: [[{ shardScale: 1 }, { shardScale: 2 }], [{ depthSpread: 0.75 }, { depthSpread: 0.3 }]] },
  'parallax-dots': { size: 400, defaults: { dotRadius: 0.32, depthSpread: 0.75 }, changes: [[{ dotRadius: 0.32 }, { dotRadius: 0.1 }], [{ depthSpread: 0.75 }, { depthSpread: 0.3 }]] },
  'parallax-hex': { size: 400, defaults: { litFraction: 0.55, depthSpread: 0.75 }, changes: [[{ litFraction: 0.55 }, { litFraction: 0.1 }], [{ depthSpread: 0.75 }, { depthSpread: 0.3 }]] },
  'parallax-ribbons': { size: 400, defaults: { waveAmplitude: 0.18, depthSpread: 0.78 }, changes: [[{ waveAmplitude: 0.18 }, { waveAmplitude: 0.05 }], [{ depthSpread: 0.78 }, { depthSpread: 0.3 }]] },
  'parallax-starcubes': { size: 400, defaults: { perspective: 0.18, cubeGrowth: 38 }, changes: [[{ perspective: 0.18 }, { perspective: 0.4 }], [{ cubeGrowth: 38 }, { cubeGrowth: 80 }]] },
  'gyroid-slice': { size: 256, defaults: { surfaceFreq: 6 }, changes: [[{ surfaceFreq: 6 }, { surfaceFreq: 12 }]] },
  'gyroid-twist': { size: 256, defaults: { surfaceFreq: 6, twistStrength: 1.5 }, changes: [[{ surfaceFreq: 6 }, { surfaceFreq: 12 }], [{ twistStrength: 1.5, twistPhase: 0.5 }, { twistStrength: 3.5, twistPhase: 0.5 }]] },
  'lattice-iso': { size: 256, defaults: { surfaceFreq: 5 }, changes: [[{ surfaceFreq: 5 }, { surfaceFreq: 10 }]] },
  'neovius-slice': { size: 256, defaults: { surfaceFreq: 6 }, changes: [[{ surfaceFreq: 6 }, { surfaceFreq: 12 }]] },
  'schwarz-p-slice': { size: 256, defaults: { surfaceFreq: 6 }, changes: [[{ surfaceFreq: 6 }, { surfaceFreq: 12 }]] },
  'iso-cube-wave': { size: 400, defaults: { gridDensity: 9, waveFreq: 0.6 } },
  'iso-hex-prisms': { size: 400, defaults: { gridDensity: 9, waveFreq: 0.6 } },
  'iso-pyramid-field': { size: 400, defaults: { gridDensity: 9, waveFreq: 0.6 } },
  'iso-tower-city': { size: 400, defaults: { gridDensity: 11, maxTower: 6 } },
  'iso-stepped-terraces': { size: 400, defaults: { gridDensity: 9, terraceSteps: 5, maxTerrace: 4 } },
};

function options(width: number, height: number, params?: ParamMap): PatternOptions {
  return { width, height, rand: createRandom(SEED), colorScheme: SCHEME, params };
}

function renderRaw(pattern: PatternGenerator, width: number, height: number, params?: ParamMap): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, options(width, height, params));
  return Uint8Array.from(ctx.getImageData(0, 0, width, height).data);
}

function buffersEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

function countForegroundPixels(buffer: Uint8Array): number {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(SCHEME.palette[0].slice(start, start + 2), 16));
  let count = 0;
  for (let index = 0; index < buffer.length; index += 4) {
    if (buffer[index] !== r || buffer[index + 1] !== g || buffer[index + 2] !== b) count++;
  }
  return count;
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function getPattern(name: string): PatternGenerator {
  const pattern = patternsByName.get(name);
  if (!pattern) throw new Error(`${name}: missing from patternsByName`);
  return pattern;
}

function getMotionCarrier(pattern: PatternGenerator) {
  const candidates = Object.entries(pattern.defaultModulations ?? {}).filter(([key, modulation]) => {
    const def = (pattern.paramDefs ?? []).find((candidate) => candidate.key === key);
    return modulation?.enabled === true && def?.type === 'slider' && def.defaultValue === 0;
  });
  expect(candidates, `${pattern.name}: expected exactly one enabled default-zero slider modulation`).toHaveLength(1);
  return candidates[0];
}

function expectPaletteAuthorityOracle(pattern: PatternGenerator): void {
  const palettes = [
    ['#112233', '#cc3344', '#33aa55', '#3366cc', '#f2c94c', '#8e44ad', '#16a085', '#f5f5f5'],
    ['#111133', '#cc6f33', '#33aa91', '#4c33cc', '#c8f24c', '#ad4497', '#1676a0', '#f5f5f5'],
    ['#221133', '#ccbb33', '#3388aa', '#9833cc', '#75f24c', '#ad4462', '#1631a0', '#f5f5f5'],
  ];
  for (const palette of palettes) {
    const canvas = createCanvas(800, 600);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    pattern.generate(ctx, {
      width: 800,
      height: 600,
      rand: createRandom(SEED),
      colorScheme: { id: 'user:palette-authority-v1', name: 'oracle', palette },
      params: { slidePhase: 0, stripeWidth: 20, rowHeight: 40, granularity: 1 },
    });
    const data = ctx.getImageData(0, 0, 800, 600).data;
    const samples = palette.map((_hex, index) => Array.from(data.slice((20 * 800 + 10 + 20 * index) * 4, (20 * 800 + 10 + 20 * index) * 4 + 4)));
    expect(samples).toEqual(palette.map((hex) => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
      255,
    ]));
  }
}

export function registerAnimatedContractTests(names: readonly string[]): void {
  describe('registry-driven animated GPU contract', () => {
    for (const name of names) {
      describe(name, () => {
        const pattern = getPattern(name);

        it('preserves schema and default-modulation contracts', () => {
          const [motionKey, modulation] = getMotionCarrier(pattern);
          const phaseDef = (pattern.paramDefs ?? []).find((def) => def.key === motionKey);
          expect(phaseDef?.type).toBe('slider');
          if (phaseDef?.type !== 'slider') throw new Error(`${name}: motion carrier is not a slider`);
          expect(phaseDef.defaultValue).toBe(0);
          const granularityDefs = (pattern.paramDefs ?? []).filter((def) => def.type === 'slider' && def.granularity);
          expect(granularityDefs, `${name}: expected one granularity slider`).toHaveLength(1);
          expect(granularityDefs[0].defaultValue).toBe(1);
          expect(pattern.defaultModulations).toBeDefined();
          expect(modulation.enabled).toBe(true);
          const source = modulation.sources[0];
          expect(source?.kind).toBe('lfo');
          if (source?.kind !== 'lfo') throw new Error(`${name}: first modulation source is not an LFO`);
          expect(Number.isInteger(source.rate)).toBe(true);
          expect(source.rate).toBeGreaterThanOrEqual(1);
          if (name === 'spiral-arms') expect(source.waveform).toBe('sawtooth');
        });

        it('preserves the shader contract', async () => {
          const [motionKey] = getMotionCarrier(pattern);
          expect(pattern.gpu).toBeDefined();
          const source = await pattern.gpu!.loadFragSource();
          expect(typeof source).toBe('string');
          expect(source.length).toBeGreaterThan(0);
          const code = stripGlslComments(source);
          expect(code).toMatch(/void\s+main\s*\(\s*\)/);
          expect(code).toContain(`uniform float u_${motionKey};`);
          expect(code).not.toContain('u_timeSec');
          expect(code).toContain('u_modActive == 0.0');
          expect(code).toContain('patternFragCoord()');
          expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);
          for (const expected of SHADER_SUBSTRING_EXPECTATIONS[name] ?? []) {
            expect(code, `${name}: missing shader-specific contract ${expected}`).toContain(expected);
          }
          expect(pattern.gpu!.programName).toBe(pattern.name);
        });

        it('builds finite, declared uniforms deterministically', async () => {
          const gpu = pattern.gpu!;
          const [motionKey] = getMotionCarrier(pattern);
          expect(gpu.buildUniforms).toBeDefined();
          const first = gpu.buildUniforms!(options(400, 400));
          const second = gpu.buildUniforms!(options(400, 400));
          expect(first).toEqual(second);
          const shader = stripGlslComments(await gpu.loadFragSource());
          const declared = new Set([...shader.matchAll(/uniform\s+(?:lowp\s+|mediump\s+|highp\s+)?(?:float|int|vec[234]|mat[234])\s+(u_[A-Za-z0-9_]+)/g)].map((match) => match[1]));
          expect(Object.keys(first).sort(), `${name}: buildUniforms keys drifted from shader declarations`).toEqual([...declared].sort());
          expect(first[`u_${motionKey}`], `${name}: default motion uniform is not neutral`).toBe(0);
          for (const [key, value] of Object.entries(first)) {
            const components = typeof value === 'number' ? [value] : Array.isArray(value) ? value : [];
            expect(components.length, `${name}: ${key} is not a numeric scalar/vector`).toBeGreaterThan(0);
            expect(components.every((component) => typeof component === 'number' && Number.isFinite(component)), `${name}: ${key} is not finite`).toBe(true);
          }
        });

        it('renders foreground at both canonical sizes', () => {
          for (const [width, height] of [[1280, 600], [400, 400]] as const) {
            const buffer = renderRaw(pattern, width, height, FOREGROUND_RENDER_EXTRAS[name]);
            const foreground = countForegroundPixels(buffer);
            expect(foreground, `${name}: blank at ${width}x${height}`).toBeGreaterThan(0);
            if (CONFIRM_NAMES.has(name)) {
              expect(foreground / (width * height), `${name}: foreground below GLSL confirm threshold`).toBeGreaterThanOrEqual(0.01);
            }
          }
        });

        it('honors granularity in CPU output', () => {
          const granularityKey = (pattern.paramDefs ?? []).find((def) => def.type === 'slider' && def.granularity)!.key;
          const extra = GRANULARITY_RENDER_EXTRAS[name] ?? {};
          const first = renderRaw(pattern, 400, 400, { [granularityKey]: 1, ...extra });
          const second = renderRaw(pattern, 400, 400, { [granularityKey]: 2, ...extra });
          expect(buffersEqual(first, second), `${name}: granularity did not affect output`).toBe(false);
        });

        it('preserves animation metadata and performance fields', () => {
          expect(pattern.animatable).toBeDefined();
          expect(pattern.animatable!.loopable).toBe(true);
          expect(pattern.animatable!.defaultDurationMs).toBe(DURATION_6000_NAMES.has(name) ? 6000 : 4000);
          expect(pattern.perfScore).toBeDefined();
          expect(['low', 'medium', 'high']).toContain(pattern.perfScore!.tier);
          const exactTier = EXACT_TIERS.get(name);
          if (exactTier) expect(pattern.perfScore!.tier).toBe(exactTier);
          expect(pattern.perfScore!.reference.isolated_p75_ms).toBeGreaterThan(0);
          expect(pattern.perfScore!.reference.composite_4_p75_ms).toBeGreaterThan(0);
        });

        if (CONFIRM_NAMES.has(name)) {
          it('preserves confirm-suite static determinism', () => {
            expect(buffersEqual(renderRaw(pattern, 320, 200), renderRaw(pattern, 320, 200))).toBe(true);
          });
        }

        if (SMALL_RENDER_NAMES.has(name)) {
          it('preserves the 64x64 foreground check', () => {
            expect(countForegroundPixels(renderRaw(pattern, 64, 64, FOREGROUND_RENDER_EXTRAS[name]))).toBeGreaterThan(0);
          });
        }

        if (GRANULARITY_UNIFORM_NAMES.has(name)) {
          it('preserves granularity-sensitive uniform building', () => {
            const first = pattern.gpu!.buildUniforms!(options(400, 400, { granularity: 1 }));
            const second = pattern.gpu!.buildUniforms!(options(400, 400, { granularity: 2 }));
            expect(first).not.toEqual(second);
            if (name === 'interference-dots') expect(second.u_cellSize).toBeCloseTo((first.u_cellSize as number) / 2, 6);
            if (name === 'kaleidoscope') expect(second.u_fieldScale).toBeGreaterThan(first.u_fieldScale as number);
            if (name === 'phyllotaxis') expect(second.u_spacing).toBeCloseTo((first.u_spacing as number) / 2, 10);
            if (name === 'plasma') expect(second.u_freq).toBeCloseTo((first.u_freq as number) * 2, 5);
          });
        }

        if (name === 'kaleidoscope') {
          it('preserves the non-zero rotation uniform passthrough', () => {
            const uniforms = pattern.gpu!.buildUniforms!(options(400, 400, { rotPhase: 1.23 }));
            expect(uniforms.u_rotPhase).toBeCloseTo(1.23, 6);
          });
        }

        const parityCase = RENDER_PARITY_CASES[name];
        if (parityCase) {
          it('preserves promoted-constant defaults and parameter influence', () => {
            const baseline = renderRaw(pattern, parityCase.size, parityCase.size);
            expect(buffersEqual(baseline, renderRaw(pattern, parityCase.size, parityCase.size, parityCase.defaults))).toBe(true);
            for (const [first, second] of parityCase.changes ?? []) {
              expect(buffersEqual(
                renderRaw(pattern, parityCase.size, parityCase.size, first),
                renderRaw(pattern, parityCase.size, parityCase.size, second),
              )).toBe(false);
            }
          });
        }

        const motionRenderCase = MOTION_RENDER_CASES[name];
        if (motionRenderCase) {
          it('preserves the live CPU motion path', () => {
            expect(buffersEqual(
              renderRaw(pattern, 400, 400, motionRenderCase[0]),
              renderRaw(pattern, 400, 400, motionRenderCase[1]),
            )).toBe(false);
          });
        }

        if (name === 'pinstripe-slide-shift') {
          it('preserves the palette-authority fixed-pixel oracle', () => {
            expectPaletteAuthorityOracle(pattern);
          });
        }
      });
    }
  });
}
