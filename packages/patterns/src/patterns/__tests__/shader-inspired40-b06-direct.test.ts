import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  resolveModulatedParams,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { bandhaniDotBloom } from '../bandhani-dot-bloom.js';
import { cmykRosette } from '../cmyk-rosette.js';
import { ditherDrift } from '../dither-drift.js';
import { eInkRefreshFront } from '../e-ink-refresh-front.js';
import { errorDiffusionStipple } from '../error-diffusion-stipple.js';
import { flipDotRippleWall } from '../flip-dot-ripple-wall.js';
import { moire } from '../moire.js';
import { newsprintFlicker } from '../newsprint-flicker.js';
import { pulsingDotGrid } from '../pulsing-dot-grid.js';
import { risoMisregister } from '../riso-misregister.js';
import { shaderInspired40B06 } from '../registry/shader-inspired40-b06.js';
import { subpixelMoireScreen } from '../subpixel-moire-screen.js';
import { thermalPrinterGhostRoll } from '../thermal-printer-ghost-roll.js';

type ParamMap = Record<string, number>;

const REPRESENTATIVE_SCHEME: ColorScheme = {
  id: 'test:display-print',
  name: 'Display and print',
  palette: [
    '#111722',
    '#f1545c',
    '#61cf81',
    '#4f86e8',
    '#e8bf4f',
    '#62ced4',
    '#a678df',
    '#eee6cb',
  ],
};

const TWO_FOREGROUND_SCHEME: ColorScheme = {
  id: 'test:two-foreground',
  name: 'Two foregrounds',
  palette: ['#172033', '#efbd55', '#55c5d5'],
};

const ONE_FOREGROUND_SCHEME: ColorScheme = {
  id: 'test:one-foreground',
  name: 'One foreground',
  palette: ['#172033', '#eed98d'],
};

const HARDWARE_SCHEME: ColorScheme = {
  id: 'test:hardware-slots',
  name: 'Hardware slots',
  palette: [
    '#08090b',
    '#f5222d',
    '#22d15f',
    '#246bfe',
    '#ffd43b',
    '#20d8dd',
    '#9c36e8',
    '#f2eee2',
  ],
};

const THERMAL_SCHEME: ColorScheme = {
  id: 'test:thermal-paper',
  name: 'Thermal paper',
  palette: [
    '#f5f0df',
    '#151313',
    '#5f3329',
    '#aaa294',
    '#7d6c54',
    '#453c35',
    '#c8bfae',
    '#ffffff',
  ],
};

const E_INK_SCHEME: ColorScheme = {
  id: 'test:e-ink-cells',
  name: 'E-ink cells',
  palette: [
    '#f7f5ea',
    '#171717',
    '#9b968b',
    '#d52e2e',
    '#e4dfd1',
    '#303030',
    '#b8b1a1',
    '#ffffff',
  ],
};

const PATTERNS = [
  subpixelMoireScreen,
  thermalPrinterGhostRoll,
  flipDotRippleWall,
  eInkRefreshFront,
] as const;

const ANIMATED_PATTERNS = [flipDotRippleWall, eInkRefreshFront] as const;

const COMPARATOR_CASES = [
  { pattern: subpixelMoireScreen, comparators: [cmykRosette, moire] },
  { pattern: thermalPrinterGhostRoll, comparators: [newsprintFlicker, risoMisregister] },
  { pattern: flipDotRippleWall, comparators: [pulsingDotGrid, bandhaniDotBloom] },
  { pattern: eInkRefreshFront, comparators: [ditherDrift, errorDiffusionStipple] },
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'subpixel-moire-screen': {
    tripletPitch: 9,
    apertureAngle: 17,
    apertureWidth: 0.45,
    fringeStrength: 0.85,
    granularity: 1,
  },
  'thermal-printer-ghost-roll': {
    feedSpacing: 10,
    dropoutRate: 0.14,
    ghostOffset: 18,
    heatSpread: 0.7,
    granularity: 1,
  },
  'flip-dot-ripple-wall': {
    dotPitch: 18,
    hingeDepth: 0.8,
    waveWidth: 0.22,
    flipPhase: 0,
    granularity: 1,
  },
  'e-ink-refresh-front': {
    dotPitch: 7,
    ghostAmount: 0.25,
    frontRoughness: 0.65,
    refreshPhase: 0,
    granularity: 1,
  },
};

const NON_DEFAULTS: Record<string, ParamMap> = {
  'subpixel-moire-screen': {
    tripletPitch: 19,
    apertureAngle: -22,
    apertureWidth: 0.64,
    fringeStrength: 0.25,
    granularity: 1.45,
  },
  'thermal-printer-ghost-roll': {
    feedSpacing: 16,
    dropoutRate: 0.32,
    ghostOffset: 31,
    heatSpread: 0.25,
    granularity: 1.45,
  },
  'flip-dot-ripple-wall': {
    dotPitch: 27,
    hingeDepth: 0.4,
    waveWidth: 0.36,
    flipPhase: 1.5708,
    granularity: 1.45,
  },
  'e-ink-refresh-front': {
    dotPitch: 13,
    ghostAmount: 0.5,
    frontRoughness: 0.25,
    refreshPhase: 1.5708,
    granularity: 1.45,
  },
};

const CONTROL_CHANGES: Record<string, Record<string, number>> = {
  'subpixel-moire-screen': {
    tripletPitch: 19,
    apertureAngle: -22,
    apertureWidth: 0.64,
    fringeStrength: 0.25,
    granularity: 1.45,
  },
  'thermal-printer-ghost-roll': {
    feedSpacing: 16,
    dropoutRate: 0.36,
    ghostOffset: 33,
    heatSpread: 0.22,
    granularity: 1.7,
  },
  'flip-dot-ripple-wall': {
    dotPitch: 27,
    hingeDepth: 0.4,
    waveWidth: 0.36,
    flipPhase: 1.5708,
    granularity: 1.45,
  },
  'e-ink-refresh-front': {
    dotPitch: 13,
    ghostAmount: 0.5,
    frontRoughness: 0.25,
    refreshPhase: 1.5708,
    granularity: 1.45,
  },
};

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params: ParamMap | null = DEFAULTS[pattern.name] ?? null,
  colorScheme: ColorScheme = REPRESENTATIVE_SCHEME,
  seed = 4981,
): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    timeSec: 0,
    ...(params === null ? {} : { params: { ...params } }),
  });
  return Uint8Array.from(ctx.getImageData(0, 0, width, height).data);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

function uniqueRgbCount(buffer: Uint8Array, stopAt = 32): number {
  const colors = new Set<number>();
  for (let index = 0; index < buffer.length; index += 4) {
    colors.add((buffer[index] << 16) | (buffer[index + 1] << 8) | buffer[index + 2]);
    if (colors.size >= stopAt) break;
  }
  return colors.size;
}

function luminanceAt(buffer: Uint8Array, width: number, x: number, y: number): number {
  const index = (y * width + x) * 4;
  return buffer[index] * 0.299 + buffer[index + 1] * 0.587 + buffer[index + 2] * 0.114;
}

function edgeEnergy(buffer: Uint8Array, width: number, height: number): number {
  const { horizontal, vertical } = directionalEdgeEnergy(buffer, width, height);
  return horizontal + vertical;
}

function directionalEdgeEnergy(
  buffer: Uint8Array,
  width: number,
  height: number,
): { horizontal: number; vertical: number } {
  let horizontal = 0;
  let vertical = 0;
  for (let y = 1; y < height; y++) {
    for (let x = 1; x < width; x++) {
      const current = luminanceAt(buffer, width, x, y);
      horizontal += Math.abs(current - luminanceAt(buffer, width, x - 1, y));
      vertical += Math.abs(current - luminanceAt(buffer, width, x, y - 1));
    }
  }
  return { horizontal, vertical };
}

function meanLuminance(buffer: Uint8Array): number {
  let total = 0;
  for (let index = 0; index < buffer.length; index += 4) {
    total += buffer[index] * 0.299 + buffer[index + 1] * 0.587 + buffer[index + 2] * 0.114;
  }
  return total / (buffer.length / 4);
}

function countExactRgb(buffer: Uint8Array, rgb: readonly [number, number, number]): number {
  let count = 0;
  for (let index = 0; index < buffer.length; index += 4) {
    if (
      buffer[index] === rgb[0]
      && buffer[index + 1] === rgb[1]
      && buffer[index + 2] === rgb[2]
    ) count++;
  }
  return count;
}

function pixelIsRgb(
  buffer: Uint8Array,
  width: number,
  x: number,
  y: number,
  rgb: readonly [number, number, number],
): boolean {
  const index = (y * width + x) * 4;
  return buffer[index] === rgb[0]
    && buffer[index + 1] === rgb[1]
    && buffer[index + 2] === rgb[2];
}

function changedPixelRatio(left: Uint8Array, right: Uint8Array): number {
  let changed = 0;
  for (let index = 0; index < left.length; index += 4) {
    if (
      left[index] !== right[index]
      || left[index + 1] !== right[index + 1]
      || left[index + 2] !== right[index + 2]
    ) changed++;
  }
  return changed / (left.length / 4);
}

function standardDeviation(values: readonly number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function isStrongSubpixel(buffer: Uint8Array, index: number): boolean {
  const r = buffer[index];
  const g = buffer[index + 1];
  const b = buffer[index + 2];
  return (
    (r > g * 1.25 && r > b * 1.25)
    || (g > r * 1.25 && g > b * 1.25)
    || (b > r * 1.25 && b > g * 1.25)
  );
}

function findSlider(pattern: PatternGenerator, key: string) {
  const def = (pattern.paramDefs ?? []).find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}: missing ${key}`).toBeDefined();
  expect(def?.type, `${pattern.name}: ${key} must be a slider`).toBe('slider');
  if (!def || def.type !== 'slider') throw new Error(`${pattern.name}: ${key} is not a slider`);
  return def;
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 400,
    height: 240,
    rand: createRandom(4981),
    colorScheme: REPRESENTATIVE_SCHEME,
    params,
  };
}

describe('shader-inspired40-b06 direct pattern contract', () => {
  it('exports the exact four-pattern registry batch in issue order', () => {
    expect(shaderInspired40B06).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'subpixel-moire-screen',
      'thermal-printer-ghost-roll',
      'flip-dot-ripple-wall',
      'e-ink-refresh-front',
    ]);
  });

  it('declares exact indexed metadata and inferred kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
      schemeMode: pattern.schemeMode,
    }))).toEqual([
      { name: 'subpixel-moire-screen', kind: 'static', schemeMode: 'indexed' },
      { name: 'thermal-printer-ghost-roll', kind: 'static', schemeMode: 'indexed' },
      { name: 'flip-dot-ripple-wall', kind: 'animated', schemeMode: 'indexed' },
      { name: 'e-ink-refresh-front', kind: 'animated', schemeMode: 'indexed' },
    ]);

    const descriptions = PATTERNS.map((pattern) => pattern.description);
    expect(new Set(descriptions).size).toBe(PATTERNS.length);
    for (const description of descriptions) {
      expect(description).toBe(description.trim());
      expect(description.length).toBeGreaterThan(60);
    }
  });

  it('freezes all issue descriptor defaults and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      const actual = Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
      );
      expect(actual, pattern.name).toEqual(DEFAULTS[pattern.name]);
      expect(findSlider(pattern, 'granularity')).toMatchObject({
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }
  });

  it('uses canonical motion domains and one physical excursion per sawtooth loop', () => {
    for (const [pattern, carrier] of [
      [flipDotRippleWall, 'flipPhase'],
      [eInkRefreshFront, 'refreshPhase'],
    ] as const) {
      expect(findSlider(pattern, carrier)).toMatchObject({
        min: -6.2832,
        max: 6.2832,
        step: 0.001,
        defaultValue: 0,
      });
      expect(pattern.defaultModulations?.[carrier]).toEqual({
        paramKey: carrier,
        enabled: true,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [Math.PI],
      });
    }
  });

  it.each(PATTERNS)('$name is byte-deterministic through its seed-randomized CPU path', (pattern) => {
    const first = render(pattern, 72, 58, null);
    const second = render(pattern, 72, 58, null);
    expect(equalBytes(first, second)).toBe(true);
  });

  it.each(PATTERNS)('$name renders nonempty square, wide, and tall frozen states', (pattern) => {
    for (const [width, height] of [[64, 64], [96, 54], [54, 96]] as const) {
      const buffer = render(pattern, width, height);
      expect(buffer.some((value, index) => index % 4 !== 3 && value !== 0), `${width}x${height}`).toBe(true);
      expect(uniqueRgbCount(buffer), `${width}x${height}`).toBeGreaterThan(1);
    }
  });

  it.each(PATTERNS)('$name survives representative, two-foreground, and one-foreground indexed palettes', (pattern) => {
    for (const scheme of [REPRESENTATIVE_SCHEME, TWO_FOREGROUND_SCHEME, ONE_FOREGROUND_SCHEME]) {
      const buffer = render(pattern, 64, 64, DEFAULTS[pattern.name], scheme);
      expect(uniqueRgbCount(buffer), `${pattern.name}: ${scheme.name}`).toBeGreaterThan(1);
    }
  });

  it.each(PATTERNS)('$name has visibly causal frozen non-default state', (pattern) => {
    const baseline = render(pattern, 88, 68, DEFAULTS[pattern.name]);
    const changed = render(pattern, 88, 68, NON_DEFAULTS[pattern.name]);
    expect(equalBytes(baseline, changed)).toBe(false);
    expect(uniqueRgbCount(changed)).toBeGreaterThan(1);
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baselineParams = DEFAULTS[pattern.name];
        const baseline = render(pattern, 96, 72, baselineParams);
        const changed = render(pattern, 96, 72, { ...baselineParams, [key]: value });
        expect(equalBytes(baseline, changed)).toBe(false);
      });
    }
  }

  it.each([subpixelMoireScreen, thermalPrinterGhostRoll])(
    '$name raises measured spatial edge energy at higher granularity',
    (pattern) => {
      const defaults = DEFAULTS[pattern.name];
      const width = 128;
      const height = 96;
      const sparse = render(pattern, width, height, { ...defaults, granularity: 0.65 });
      const dense = render(pattern, width, height, { ...defaults, granularity: 1.8 });
      expect(edgeEnergy(dense, width, height), pattern.name).toBeGreaterThan(
        edgeEnergy(sparse, width, height),
      );
    },
  );

  it.each(ANIMATED_PATTERNS)(
    '$name reduces its canvas-relative GPU device pitch as granularity rises',
    (pattern) => {
      const defaults = DEFAULTS[pattern.name];
      const sparse = pattern.gpu!.buildUniforms!(gpuOptions({ ...defaults, granularity: 0.65 }));
      const dense = pattern.gpu!.buildUniforms!(gpuOptions({ ...defaults, granularity: 1.8 }));
      expect(dense.u_dotPitch as number).toBeLessThan(sparse.u_dotPitch as number);
      expect((dense.u_dotPitch as number) / (sparse.u_dotPitch as number)).toBeCloseTo(
        0.65 / 1.8,
        10,
      );
    },
  );

  it.each(ANIMATED_PATTERNS)(
    '$name supplies a deterministic Canvas2D fallback with live host motion',
    (pattern) => {
      const carrier = pattern === flipDotRippleWall ? 'flipPhase' : 'refreshPhase';
      const baselineParams = { ...DEFAULTS[pattern.name], [carrier]: 0 };
      const movedParams = { ...DEFAULTS[pattern.name], [carrier]: -Math.PI * 0.5 };
      const first = render(pattern, 96, 64, baselineParams);
      const moved = render(pattern, 96, 64, movedParams);
      expect(equalBytes(first, moved)).toBe(false);
      expect(equalBytes(first, render(pattern, 96, 64, baselineParams))).toBe(true);
    },
  );

  it.each(ANIMATED_PATTERNS)('$name closes both host and direct phase loops exactly', (pattern) => {
    const defaults = DEFAULTS[pattern.name];
    const carrier = pattern === flipDotRippleWall ? 'flipPhase' : 'refreshPhase';
    const args = {
      baseParams: defaults,
      modulations: pattern.defaultModulations,
      paramDefs: pattern.paramDefs,
      center: defaults,
      durationSec: 4,
    };
    const start = resolveModulatedParams({ ...args, timeSec: 0 });
    const moving = resolveModulatedParams({ ...args, timeSec: 1 });
    const end = resolveModulatedParams({ ...args, timeSec: 4 });
    expect(end).toEqual(start);
    expect(equalBytes(render(pattern, 96, 64, start), render(pattern, 96, 64, end))).toBe(true);
    expect(equalBytes(render(pattern, 96, 64, start), render(pattern, 96, 64, moving))).toBe(false);
    expect(equalBytes(
      render(pattern, 96, 64, { ...defaults, [carrier]: 0 }),
      render(pattern, 96, 64, { ...defaults, [carrier]: Math.PI * 2 }),
    )).toBe(true);
    expect(pattern.animatable).toEqual({ defaultDurationMs: 4000, defaultFps: 30, loopable: true });
  });

  it('moves the constant-speed e-ink front on every frame and closes with a bounded seam', async () => {
    const defaults = DEFAULTS[eInkRefreshFront.name];
    const frames = Array.from({ length: 120 }, (_, frameIndex) => resolveModulatedParams({
      baseParams: defaults,
      modulations: eInkRefreshFront.defaultModulations,
      paramDefs: eInkRefreshFront.paramDefs,
      center: defaults,
      timeSec: frameIndex / 30,
      durationSec: 4,
    }));

    for (const [width, height] of [
      [64, 64],
      [96, 64],
      [128, 80],
      [160, 112],
      [240, 160],
    ] as const) {
      const first = render(eInkRefreshFront, width, height, frames[0], E_INK_SCHEME);
      let previous = first;
      for (let frameIndex = 1; frameIndex < frames.length; frameIndex++) {
        const current = render(
          eInkRefreshFront,
          width,
          height,
          frames[frameIndex],
          E_INK_SCHEME,
        );
        expect(
          equalBytes(previous, current),
          `${width}x${height}: duplicate frames ${frameIndex - 1}->${frameIndex}`,
        ).toBe(false);
        previous = current;
      }
      const seamChange = changedPixelRatio(previous, first);
      expect(seamChange, `${width}x${height}: frame 119->0 must move`).toBeGreaterThan(0);
      expect(seamChange, `${width}x${height}: frame 119->0 bounded delta`).toBeLessThan(0.08);
    }

    const code = stripGlslComments(await eInkRefreshFront.gpu!.loadFragSource());
    expect(code).toContain('float frontTurn = fract(wrappedPhase / EIRF_TWO_PI + 0.25);');
    expect(code).toContain('float progress = 1.0 - abs(frontTurn * 2.0 - 1.0);');
    expect(code).not.toMatch(/progress\s*=.*sin\s*\(/);
  });

  it('resolves both frozen e-ink states to one periodic material front excursion', () => {
    for (const [state, baseParams] of [
      ['default', DEFAULTS[eInkRefreshFront.name]],
      ['nondefault', NON_DEFAULTS[eInkRefreshFront.name]],
    ] as const) {
      const resolved = [0, 1, 2, 3, 4].map((timeSec) => resolveModulatedParams({
        baseParams,
        modulations: eInkRefreshFront.defaultModulations,
        paramDefs: eInkRefreshFront.paramDefs,
        center: baseParams,
        timeSec,
        durationSec: 4,
      }));
      expect(resolved.map((frame) => frame.refreshPhase), state).toEqual([
        baseParams.refreshPhase - Math.PI,
        baseParams.refreshPhase - Math.PI / 2,
        baseParams.refreshPhase,
        baseParams.refreshPhase + Math.PI / 2,
        baseParams.refreshPhase - Math.PI,
      ]);
      const frames = resolved.map((params) => render(
        eInkRefreshFront,
        160,
        112,
        params,
        E_INK_SCHEME,
      ));
      expect(equalBytes(frames[0], frames[4]), state).toBe(true);
      const distinctFrames = frames.filter((frame, index) => (
        frames.slice(0, index).every((previous) => !equalBytes(previous, frame))
      ));
      expect(distinctFrames.length, state).toBeGreaterThanOrEqual(3);
      for (let index = 0; index < frames.length - 1; index++) {
        expect(changedPixelRatio(frames[index], frames[index + 1]), `${state}: ${index}`)
          .toBeGreaterThan(0.06);
      }
    }
  });

  it('resolves both frozen flip-dot states to one material radial ripple', () => {
    for (const [state, baseParams] of [
      ['default', DEFAULTS[flipDotRippleWall.name]],
      ['nondefault', NON_DEFAULTS[flipDotRippleWall.name]],
    ] as const) {
      const resolved = [0, 1, 2, 3, 4].map((timeSec) => resolveModulatedParams({
        baseParams,
        modulations: flipDotRippleWall.defaultModulations,
        paramDefs: flipDotRippleWall.paramDefs,
        center: baseParams,
        timeSec,
        durationSec: 4,
      }));
      expect(resolved.map((frame) => frame.flipPhase), state).toEqual([
        baseParams.flipPhase - Math.PI,
        baseParams.flipPhase - Math.PI / 2,
        baseParams.flipPhase,
        baseParams.flipPhase + Math.PI / 2,
        baseParams.flipPhase - Math.PI,
      ]);
      const frames = resolved.map((params) => render(
        flipDotRippleWall,
        160,
        112,
        params,
        HARDWARE_SCHEME,
      ));
      expect(equalBytes(frames[0], frames[4]), state).toBe(true);
      expect(equalBytes(frames[1], frames[3]), state).toBe(false);
      for (let index = 0; index < frames.length - 1; index++) {
        expect(changedPixelRatio(frames[index], frames[index + 1]), `${state}: ${index}`)
          .toBeGreaterThan(0.15);
      }
    }
  });

  it.each(ANIMATED_PATTERNS)(
    '$name honors lazy shader, finite uniform, transform, and host-motion contracts',
    async (pattern) => {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      expect(pattern.perfScore?.tier).toBe('low');
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);

      const declared = [...code.matchAll(/uniform\s+(?:float|vec2)\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      for (const params of [DEFAULTS[pattern.name], NON_DEFAULTS[pattern.name]]) {
        const first = pattern.gpu!.buildUniforms!(gpuOptions(params));
        const second = pattern.gpu!.buildUniforms!(gpuOptions(params));
        expect(first).toEqual(second);
        expect(Object.keys(first).sort()).toEqual(declared);
        for (const value of Object.values(first)) {
          const numbers = Array.isArray(value) ? value : [value];
          expect(numbers.length).toBeGreaterThan(0);
          expect(numbers.every((number) => Number.isFinite(number))).toBe(true);
        }
      }

      const uniformByControl = pattern === flipDotRippleWall
        ? {
            dotPitch: 'u_dotPitch',
            hingeDepth: 'u_hingeDepth',
            waveWidth: 'u_waveWidth',
            flipPhase: 'u_flipPhase',
            granularity: 'u_dotPitch',
          }
        : {
            dotPitch: 'u_dotPitch',
            ghostAmount: 'u_ghostAmount',
            frontRoughness: 'u_frontRoughness',
            refreshPhase: 'u_refreshPhase',
            granularity: 'u_dotPitch',
          };
      const baseline = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      for (const [control, uniform] of Object.entries(uniformByControl)) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changed[uniform], `${pattern.name}: ${control} GPU influence`).not.toBe(
          baseline[uniform],
        );
      }
    },
  );

  it('bounds all three subpixels in display cells under a separate two-axis aperture beat', () => {
    const width = 192;
    const height = 144;
    const buffer = render(subpixelMoireScreen, width, height, DEFAULTS[subpixelMoireScreen.name], HARDWARE_SCHEME);
    const dominant = [0, 0, 0];
    let masked = 0;
    for (let index = 0; index < buffer.length; index += 4) {
      const channels = [buffer[index], buffer[index + 1], buffer[index + 2]];
      const maximum = Math.max(...channels);
      const minimum = Math.min(...channels);
      if (maximum - minimum > 25) dominant[channels.indexOf(maximum)]++;
      // Slot 4 is the aperture web in this diagnostic scheme: yellow against
      // the dark substrate, distinct from each red/green/blue bar.
      if (
        channels[0] > 70
        && channels[1] > 70
        && channels[2] < Math.min(channels[0], channels[1]) * 0.7
      ) masked++;
    }
    expect(dominant.every((count) => count > 200)).toBe(true);
    expect(masked).toBeGreaterThan(300);

    // Every display row has a physical horizontal gutter. The old stripe-wall
    // implementation had no such bounded-cell rows.
    const pitch = height / DEFAULTS[subpixelMoireScreen.name].tripletPitch;
    const rowPitch = pitch * 0.78;
    const gutterFractions: number[] = [];
    const centerFractions: number[] = [];
    for (let cellY = -5; cellY <= 5; cellY++) {
      for (const [offset, fractions] of [[0, centerFractions], [0.5, gutterFractions]] as const) {
        const y = Math.round(height * 0.5 - 0.5 + (cellY + offset) * rowPitch);
        if (y < 0 || y >= height) continue;
        let colored = 0;
        for (let x = 0; x < width; x++) {
          if (isStrongSubpixel(buffer, (y * width + x) * 4)) colored++;
        }
        fractions.push(colored / width);
      }
    }
    expect(Math.max(...gutterFractions)).toBeLessThan(0.08);
    expect(centerFractions.filter((fraction) => fraction > 0.1).length)
      .toBeGreaterThan(centerFractions.length * 0.7);

    // Coarse means must vary well beyond pixel-level aperture texture: this is
    // the visible, large-scale beat between the mismatched 2-D lattices.
    const coarseMeans: number[] = [];
    const blockWidth = 32;
    const blockHeight = 24;
    for (let by = 0; by < height; by += blockHeight) {
      for (let bx = 0; bx < width; bx += blockWidth) {
        let sum = 0;
        for (let y = by; y < by + blockHeight; y++) {
          for (let x = bx; x < bx + blockWidth; x++) {
            sum += luminanceAt(buffer, width, x, y);
          }
        }
        coarseMeans.push(sum / (blockWidth * blockHeight));
      }
    }
    expect(Math.max(...coarseMeans) - Math.min(...coarseMeans)).toBeGreaterThan(12);
  });

  it('keeps thermal damage subtractive and feed-directed', () => {
    const width = 128;
    const height = 96;
    const defaults = DEFAULTS[thermalPrinterGhostRoll.name];
    const baseline = render(thermalPrinterGhostRoll, width, height, defaults, THERMAL_SCHEME);
    const edges = directionalEdgeEnergy(baseline, width, height);
    // Horizontal feed bands change primarily while crossing rows (vertical
    // pixel comparisons), even with smaller head-element dropout cuts.
    expect(edges.vertical).toBeGreaterThan(edges.horizontal);

    const intact = render(
      thermalPrinterGhostRoll,
      width,
      height,
      { ...defaults, dropoutRate: 0 },
      THERMAL_SCHEME,
    );
    const worn = render(
      thermalPrinterGhostRoll,
      width,
      height,
      { ...defaults, dropoutRate: 0.36 },
      THERMAL_SCHEME,
    );
    // Dropout removes dark heat from light paper; it does not add dirt.
    expect(meanLuminance(worn)).toBeGreaterThan(meanLuminance(intact));
    expect(equalBytes(worn, intact)).toBe(false);
  });

  it('shows front and reverse flip-disc faces in one ripple without radius pulsing', async () => {
    const buffer = render(
      flipDotRippleWall,
      128,
      96,
      DEFAULTS[flipDotRippleWall.name],
      HARDWARE_SCHEME,
    );
    let frontPixels = 0;
    let reversePixels = 0;
    for (let index = 0; index < buffer.length; index += 4) {
      const r = buffer[index];
      const g = buffer[index + 1];
      const b = buffer[index + 2];
      if (r > g * 1.35 && r > b * 1.35) frontPixels++;
      if (g > r * 1.25 && b > r * 1.25) reversePixels++;
    }
    expect(frontPixels).toBeGreaterThan(120);
    expect(reversePixels).toBeGreaterThan(80);

    const code = stripGlslComments(await flipDotRippleWall.gpu!.loadFragSource());
    expect(code).toContain('hingeAngle');
    expect(code).toContain('projectedHeight');
    expect(code).toContain('reverseFace');
    expect(code).toContain('cos(hingeAngle)');
    expect(code).not.toMatch(/radius\s*=.*u_flipPhase/);
  });

  it('updates e-ink by a coherent bistable front and confines ghost color to cleared cells', async () => {
    const defaults = DEFAULTS[eInkRefreshFront.name];
    const noGhost = render(
      eInkRefreshFront,
      112,
      80,
      { ...defaults, ghostAmount: 0 },
      E_INK_SCHEME,
    );
    const strongGhost = render(
      eInkRefreshFront,
      112,
      80,
      { ...defaults, ghostAmount: 0.7 },
      E_INK_SCHEME,
    );
    expect(countExactRgb(noGhost, [155, 150, 139])).toBe(0);
    expect(countExactRgb(strongGhost, [155, 150, 139])).toBeGreaterThan(8);

    const width = 112;
    const height = 80;
    const earlier = render(
      eInkRefreshFront,
      width,
      height,
      { ...defaults, refreshPhase: -Math.PI * 0.5 },
      E_INK_SCHEME,
    );
    const later = render(
      eInkRefreshFront,
      width,
      height,
      { ...defaults, refreshPhase: 0 },
      E_INK_SCHEME,
    );
    const changedColumns: number[] = [];
    for (let x = 0; x < width; x++) {
      let changed = false;
      for (let y = 0; y < height && !changed; y++) {
        const index = (y * width + x) * 4;
        changed = earlier[index] !== later[index]
          || earlier[index + 1] !== later[index + 1]
          || earlier[index + 2] !== later[index + 2];
      }
      if (changed) changedColumns.push(x);
    }
    expect(changedColumns.length).toBeGreaterThan(10);
    expect(changedColumns.length).toBeLessThan(width * 0.72);
    expect(changedColumns.at(-1)! - changedColumns[0]).toBeLessThan(width * 0.72);

    // At a straight diagnostic front, fresh target pigment is solid while old
    // source pigment is hollow. The two memories also run on opposing diagonal
    // cell sequences, making the before/after state structural, not random.
    const diagnosticWidth = 240;
    const diagnosticHeight = 160;
    const diagnostic = render(
      eInkRefreshFront,
      diagnosticWidth,
      diagnosticHeight,
      { ...defaults, ghostAmount: 0, frontRoughness: 0, refreshPhase: 0 },
      E_INK_SCHEME,
    );
    const pitch = diagnosticHeight / defaults.dotPitch;
    let solidNewCells = 0;
    let hollowOldCells = 0;
    for (let cellY = -3; cellY <= 3; cellY++) {
      for (let cellX = -4; cellX <= 4; cellX++) {
        const centerX = diagnosticWidth * 0.5 + cellX * pitch;
        const centerY = diagnosticHeight * 0.5 + cellY * pitch;
        if (
          centerX < 1
          || centerX >= diagnosticWidth - 1
          || centerY < 1
          || centerY >= diagnosticHeight - 1
          || Math.abs(centerX - diagnosticWidth * 0.5) < pitch * 1.2
        ) continue;
        const x = Math.round(centerX - 0.5);
        const y = Math.round(centerY - 0.5);
        const updated = centerX / diagnosticWidth <= 0.5;
        const sourceState = ((cellX + cellY) % 4 + 4) % 4 < 2;
        const targetState = ((cellX - cellY + 1) % 4 + 4) % 4 < 2;
        if (updated && targetState) {
          expect(pixelIsRgb(diagnostic, diagnosticWidth, x, y, [23, 23, 23])).toBe(true);
          solidNewCells++;
        }
        if (!updated && sourceState) {
          const ringX = Math.round(centerX + pitch * 0.26 - 0.5);
          expect(pixelIsRgb(diagnostic, diagnosticWidth, x, y, [247, 245, 234])).toBe(true);
          expect(pixelIsRgb(diagnostic, diagnosticWidth, ringX, y, [23, 23, 23])).toBe(true);
          hollowOldCells++;
        }
      }
    }
    expect(solidNewCells).toBeGreaterThan(6);
    expect(hollowOldCells).toBeGreaterThan(6);

    // The frozen audit roughness changes the actual row-wise boundary
    // excursion, not merely a handful of rings at a straight column.
    const roughWidth = 320;
    const roughHeight = 240;
    const boundarySpread = (frontRoughness: number): number => {
      const frame = render(
        eInkRefreshFront,
        roughWidth,
        roughHeight,
        { ...defaults, ghostAmount: 0, frontRoughness, refreshPhase: 0 },
        E_INK_SCHEME,
      );
      const rowPitch = roughHeight / defaults.dotPitch;
      const centers: number[] = [];
      for (let cellY = -3; cellY <= 3; cellY++) {
        const y = Math.round(roughHeight * 0.5 + cellY * rowPitch - 0.5);
        const electrodeXs: number[] = [];
        for (let x = 0; x < roughWidth; x++) {
          if (pixelIsRgb(frame, roughWidth, x, y, [213, 46, 46])) electrodeXs.push(x);
        }
        expect(electrodeXs.length).toBeGreaterThan(0);
        centers.push(electrodeXs.reduce((sum, x) => sum + x, 0) / electrodeXs.length);
      }
      return standardDeviation(centers);
    };
    const auditRoughnessSpread = boundarySpread(NON_DEFAULTS[eInkRefreshFront.name].frontRoughness);
    expect(boundarySpread(defaults.frontRoughness))
      .toBeGreaterThan(auditRoughnessSpread * 1.8);
    expect(auditRoughnessSpread).toBeGreaterThan(boundarySpread(0.05) * 2);

    const code = stripGlslComments(await eInkRefreshFront.gpu!.loadFragSource());
    expect(code).toContain('bool updated');
    expect(code).toContain('bool sourceState');
    expect(code).toContain('bool targetState');
    expect(code).toContain('bool clearedCell');
    expect(code).toContain('oldPigmentMask');
    expect(code).toContain('newPigmentMask');
    expect(code).toContain('frontTrace');
    expect(code).not.toContain('hash21');
    expect(code).not.toContain('noise2d');
  });

  it.each(COMPARATOR_CASES)(
    '$pattern.name stays byte-distinct from both named live comparators',
    ({ pattern, comparators: [firstComparator, secondComparator] }) => {
      const candidate = render(pattern, 64, 64, DEFAULTS[pattern.name], REPRESENTATIVE_SCHEME);
      const first = render(firstComparator, 64, 64, null, REPRESENTATIVE_SCHEME);
      const second = render(secondComparator, 64, 64, null, REPRESENTATIVE_SCHEME);
      expect(equalBytes(candidate, first), `${pattern.name} vs ${firstComparator.name}`).toBe(false);
      expect(equalBytes(candidate, second), `${pattern.name} vs ${secondComparator.name}`).toBe(false);
    },
  );
});
