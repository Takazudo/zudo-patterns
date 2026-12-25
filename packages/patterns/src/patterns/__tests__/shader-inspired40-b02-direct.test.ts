import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  resolveModulatedParams,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { anodizedInterferenceBands } from '../anodized-interference-bands.js';
import { chromaticPenumbraLattice } from '../chromatic-penumbra-lattice.js';
import { frostThawWindows } from '../frost-thaw-windows.js';
import { seaSurfaceSunglint } from '../sea-surface-sunglint.js';
import { shaderInspired40B02 } from '../registry/shader-inspired40-b02.js';

type ParamMap = Record<string, number>;

const TWO_PI = Math.PI * 2;
const SCHEME: ColorScheme = {
  id: 'builtin:b02-direct',
  name: 'B02 direct',
  palette: [
    '#101725', '#f3b93f', '#39b8ba', '#d45a75',
    '#6f79d8', '#d6e6f2', '#7ec16e', '#f28d45',
  ],
};
const MINIMAL_SCHEME: ColorScheme = {
  id: 'user:b02-minimal',
  name: 'B02 one foreground',
  palette: ['#07101c', '#edf5ff'],
};

const ANODIZED_DEFAULTS: ParamMap = {
  bandScale: 7,
  warpStrength: 1.1,
  brushDensity: 0.8,
  oxideOffset: 0.65,
  granularity: 1,
};
const ANODIZED_NONDEFAULTS: ParamMap = {
  bandScale: 10,
  warpStrength: 0.7,
  brushDensity: 1.1,
  oxideOffset: 0.25,
  granularity: 1.45,
};
const PENUMBRA_DEFAULTS: ParamMap = {
  occluderScale: 0.7,
  shadowOffset: 0.18,
  softness: 0.55,
  latticeSkew: 0.2,
  granularity: 1,
};
const SUNGLINT_DEFAULTS: ParamMap = {
  waveScale: 9,
  crossWave: 0.65,
  glintThreshold: 0.82,
  wavePhase: 0,
  granularity: 1,
};
const SUNGLINT_NONDEFAULTS: ParamMap = {
  waveScale: 11.75,
  crossWave: 0.45,
  glintThreshold: 0.74,
  wavePhase: 1.5708,
  granularity: 1.45,
};
const FROST_DEFAULTS: ParamMap = {
  branchDensity: 0.8,
  windowScale: 0.55,
  edgeFeather: 0.18,
  thawPhase: 0,
  granularity: 1,
};
const FROST_NONDEFAULTS: ParamMap = {
  branchDensity: 0.55,
  windowScale: 0.45,
  edgeFeather: 0.12,
  thawPhase: 1.5708,
  granularity: 1.45,
};

const CASES: Array<[PatternGenerator, ParamMap]> = [
  [anodizedInterferenceBands, ANODIZED_DEFAULTS],
  [chromaticPenumbraLattice, PENUMBRA_DEFAULTS],
  [seaSurfaceSunglint, SUNGLINT_DEFAULTS],
  [frostThawWindows, FROST_DEFAULTS],
];

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params?: ParamMap,
  colorScheme: ColorScheme = SCHEME,
  seed = 4977,
): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const options: PatternOptions = {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    params,
  };
  pattern.generate(ctx, options);
  return Uint8Array.from(ctx.getImageData(0, 0, width, height).data);
}

function equalBuffers(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

function uniqueRgbCount(buffer: Uint8Array): number {
  const colors = new Set<number>();
  for (let index = 0; index < buffer.length; index += 4) {
    colors.add(buffer[index] * 65536 + buffer[index + 1] * 256 + buffer[index + 2]);
  }
  return colors.size;
}

function edgeActivity(buffer: Uint8Array, width: number, height: number): number {
  const luma = (index: number): number =>
    buffer[index] * 0.299 + buffer[index + 1] * 0.587 + buffer[index + 2] * 0.114;
  let activity = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      if (x > 0) activity += Math.abs(luma(index) - luma(index - 4));
      if (y > 0) activity += Math.abs(luma(index) - luma(index - width * 4));
    }
  }
  return activity;
}

function meanAbsoluteRgbDelta(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length);
  let delta = 0;
  for (let index = 0; index < a.length; index += 4) {
    delta += Math.abs(a[index] - b[index]);
    delta += Math.abs(a[index + 1] - b[index + 1]);
    delta += Math.abs(a[index + 2] - b[index + 2]);
  }
  return delta / (a.length / 4 * 3);
}

function changedPixelRatio(a: Uint8Array, b: Uint8Array, threshold = 2): number {
  expect(a.length).toBe(b.length);
  let changed = 0;
  for (let index = 0; index < a.length; index += 4) {
    const delta = (
      Math.abs(a[index] - b[index])
      + Math.abs(a[index + 1] - b[index + 1])
      + Math.abs(a[index + 2] - b[index + 2])
    ) / 3;
    if (delta > threshold) changed++;
  }
  return changed / (a.length / 4);
}

function directionalGradientEnergy(
  buffer: Uint8Array,
  width: number,
  height: number,
): { horizontal: number; vertical: number } {
  const luma = (index: number): number =>
    buffer[index] * 0.2126 + buffer[index + 1] * 0.7152 + buffer[index + 2] * 0.0722;
  let horizontal = 0;
  let vertical = 0;
  let horizontalPairs = 0;
  let verticalPairs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      if (x > 0) {
        horizontal += Math.abs(luma(index) - luma(index - 4));
        horizontalPairs++;
      }
      if (y > 0) {
        vertical += Math.abs(luma(index) - luma(index - width * 4));
        verticalPairs++;
      }
    }
  }
  return { horizontal: horizontal / horizontalPairs, vertical: vertical / verticalPairs };
}

function sunglintStats(
  buffer: Uint8Array,
  width: number,
  height: number,
): { brightRatio: number; emptyBlocks: number; maxBlockRatio: number; seaLumaSpread: number } {
  const blockBright = Array.from({ length: 48 }, () => 0);
  const blockPixels = Array.from({ length: 48 }, () => 0);
  const seaLuma: number[] = [];
  let bright = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const maxChannel = Math.max(buffer[index], buffer[index + 1], buffer[index + 2]);
      const blockX = Math.min(7, Math.floor(x / width * 8));
      const blockY = Math.min(5, Math.floor(y / height * 6));
      const blockIndex = blockY * 8 + blockX;
      blockPixels[blockIndex]++;
      if (maxChannel > 120) {
        bright++;
        blockBright[blockIndex]++;
      } else {
        seaLuma.push(
          buffer[index] * 0.2126 + buffer[index + 1] * 0.7152 + buffer[index + 2] * 0.0722,
        );
      }
    }
  }
  seaLuma.sort((left, right) => left - right);
  const blockRatios = blockBright.map((count, index) => count / blockPixels[index]);
  return {
    brightRatio: bright / (width * height),
    emptyBlocks: blockRatios.filter((ratio) => ratio < 0.0005).length,
    maxBlockRatio: Math.max(...blockRatios),
    seaLumaSpread:
      seaLuma[Math.floor(seaLuma.length * 0.9)] - seaLuma[Math.floor(seaLuma.length * 0.1)],
  };
}

function frostWindowStats(
  buffer: Uint8Array,
  width: number,
  height: number,
): { darkRatio: number; solidInteriorRatio: number } {
  const luma = (x: number, y: number): number => {
    const index = (y * width + x) * 4;
    return buffer[index] * 0.2126 + buffer[index + 1] * 0.7152 + buffer[index + 2] * 0.0722;
  };
  let dark = 0;
  let solidInterior = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (luma(x, y) >= 80) continue;
      dark++;
      if (
        luma(x - 1, y) < 80
        && luma(x + 1, y) < 80
        && luma(x, y - 1) < 80
        && luma(x, y + 1) < 80
      ) {
        solidInterior++;
      }
    }
  }
  return {
    darkRatio: dark / ((width - 2) * (height - 2)),
    solidInteriorRatio: solidInterior / Math.max(1, dark),
  };
}

function defaultsOf(pattern: PatternGenerator): ParamMap {
  return Object.fromEntries(
    (pattern.paramDefs ?? [])
      .filter((definition) => definition.type === 'slider')
      .map((definition) => [definition.key, definition.defaultValue]),
  );
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function resolveAt(
  pattern: PatternGenerator,
  baseParams: ParamMap,
  timeSec: number,
): ParamMap {
  return resolveModulatedParams({
    baseParams,
    modulations: pattern.defaultModulations,
    paramDefs: pattern.paramDefs,
    center: baseParams,
    timeSec,
    durationSec: 4,
  });
}

function frostOpeningAtPhase(thawPhase: number): number {
  const phase = thawPhase - Math.floor(thawPhase / TWO_PI) * TWO_PI;
  const cosineThaw = 0.5 - 0.5 * Math.cos(phase);
  const thaw = Math.max(0, Math.min(
    1,
    cosineThaw + Math.sin(phase) * cosineThaw * (1 - cosineThaw) * 0.3,
  ));
  return Math.sqrt(thaw);
}

function countCircularExtrema(values: number[]): { maxima: number; minima: number } {
  let maxima = 0;
  let minima = 0;
  for (let index = 0; index < values.length; index++) {
    const previous = values[(index + values.length - 1) % values.length];
    const current = values[index];
    const next = values[(index + 1) % values.length];
    if (current > previous && current > next) maxima++;
    if (current < previous && current < next) minima++;
  }
  return { maxima, minima };
}

describe('shader-inspired40 B02 direct contract', () => {
  it('exports the exact four-pattern batch in issue order with frozen scheme metadata', () => {
    expect(shaderInspired40B02).toEqual([
      anodizedInterferenceBands,
      chromaticPenumbraLattice,
      seaSurfaceSunglint,
      frostThawWindows,
    ]);
    expect(shaderInspired40B02.map((pattern) => pattern.name)).toEqual([
      'anodized-interference-bands',
      'chromatic-penumbra-lattice',
      'sea-surface-sunglint',
      'frost-thaw-windows',
    ]);
    expect(shaderInspired40B02.map((pattern) => pattern.schemeMode)).toEqual([
      'cyclic', 'indexed', 'cyclic', 'indexed',
    ]);
    expect(new Set(shaderInspired40B02.map((pattern) => pattern.description)).size).toBe(4);
  });

  it('freezes the four descriptor defaults and canonical granularity defaults', () => {
    expect(defaultsOf(anodizedInterferenceBands)).toEqual(ANODIZED_DEFAULTS);
    expect(defaultsOf(chromaticPenumbraLattice)).toEqual(PENUMBRA_DEFAULTS);
    expect(defaultsOf(seaSurfaceSunglint)).toEqual(SUNGLINT_DEFAULTS);
    expect(defaultsOf(frostThawWindows)).toEqual(FROST_DEFAULTS);
    for (const [pattern] of CASES) {
      const granularity = pattern.paramDefs?.find((definition) => definition.key === 'granularity');
      expect(granularity).toMatchObject({
        type: 'slider', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true,
      });
    }
  });

  it('freezes the three repaired audit non-default tuples', () => {
    expect(ANODIZED_NONDEFAULTS).toEqual({
      bandScale: 10, warpStrength: 0.7, brushDensity: 1.1, oxideOffset: 0.25, granularity: 1.45,
    });
    expect(SUNGLINT_NONDEFAULTS).toEqual({
      waveScale: 11.75, crossWave: 0.45, glintThreshold: 0.74, wavePhase: 1.5708, granularity: 1.45,
    });
    expect(FROST_NONDEFAULTS).toEqual({
      branchDensity: 0.55, windowScale: 0.45, edgeFeather: 0.12, thawPhase: 1.5708, granularity: 1.45,
    });
  });

  it('freezes host-only motion carriers, loop metadata, and exact LFO recipes', () => {
    for (const [pattern, phaseKey, waveform, lfoPhase, depth] of [
      [seaSurfaceSunglint, 'wavePhase', 'sawtooth', 0, Math.PI],
      [frostThawWindows, 'thawPhase', 'sawtooth', 0.5, Math.PI],
    ] as const) {
      const definition = pattern.paramDefs?.find((candidate) => candidate.key === phaseKey);
      expect(definition).toMatchObject({
        type: 'slider', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0,
      });
      const modulation = pattern.defaultModulations?.[phaseKey];
      expect(modulation).toMatchObject({
        paramKey: phaseKey,
        enabled: true,
        sources: [{ kind: 'lfo', waveform, rate: 1, phase: lfoPhase }],
        depths: [depth],
      });
      expect(pattern.animatable).toEqual({ defaultDurationMs: 4000, defaultFps: 30, loopable: true });
      expect(pattern.perfScore?.tier).toBe('low');
      expect(pattern.perfScore?.reference.isolated_p75_ms).toBeGreaterThan(0);
    }
  });

  it.each(CASES)('$0 is deterministic, nonempty at 64px, square, and wide aspects', (pattern, params) => {
    const first = render(pattern, 64, 64);
    const second = render(pattern, 64, 64);
    expect(equalBuffers(first, second)).toBe(true);
    expect(uniqueRgbCount(first), `${pattern.name}: blank 64x64 fallback`).toBeGreaterThan(1);
    expect(uniqueRgbCount(render(pattern, 72, 72, params)), `${pattern.name}: blank square`).toBeGreaterThan(1);
    expect(uniqueRgbCount(render(pattern, 120, 48, params)), `${pattern.name}: blank wide`).toBeGreaterThan(1);
  });

  it.each(CASES)('$0 remains nonempty with exactly one foreground color', (pattern, params) => {
    const buffer = render(pattern, 64, 64, params, MINIMAL_SCHEME);
    expect(uniqueRgbCount(buffer), `${pattern.name}: collapsed on two-slot palette`).toBeGreaterThan(1);
    for (let index = 3; index < buffer.length; index += 4) expect(buffer[index]).toBe(255);
  });

  it.each([
    [anodizedInterferenceBands, ANODIZED_DEFAULTS, 'bandScale', 4, 11],
    [anodizedInterferenceBands, ANODIZED_DEFAULTS, 'warpStrength', 0.35, 1.8],
    [anodizedInterferenceBands, ANODIZED_DEFAULTS, 'brushDensity', 0.25, 1.4],
    [anodizedInterferenceBands, ANODIZED_DEFAULTS, 'oxideOffset', 0.05, 0.95],
    [chromaticPenumbraLattice, PENUMBRA_DEFAULTS, 'occluderScale', 0.45, 0.9],
    [chromaticPenumbraLattice, PENUMBRA_DEFAULTS, 'shadowOffset', 0.08, 0.3],
    [chromaticPenumbraLattice, PENUMBRA_DEFAULTS, 'softness', 0.2, 0.9],
    [chromaticPenumbraLattice, PENUMBRA_DEFAULTS, 'latticeSkew', -0.3, 0.3],
    [seaSurfaceSunglint, SUNGLINT_DEFAULTS, 'waveScale', 5, 14],
    [seaSurfaceSunglint, SUNGLINT_DEFAULTS, 'crossWave', 0.25, 1],
    [seaSurfaceSunglint, SUNGLINT_DEFAULTS, 'glintThreshold', 0.68, 0.94],
    [frostThawWindows, { ...FROST_DEFAULTS, thawPhase: Math.PI }, 'branchDensity', 0.35, 1.25],
    [frostThawWindows, { ...FROST_DEFAULTS, thawPhase: Math.PI }, 'windowScale', 0.3, 0.8],
    [frostThawWindows, { ...FROST_DEFAULTS, thawPhase: Math.PI }, 'edgeFeather', 0.06, 0.3],
  ] as Array<[PatternGenerator, ParamMap, string, number, number]>)(
    '$0 honors non-default $2 control values',
    (pattern, base, key, low, high) => {
      const lowBuffer = render(pattern, 56, 56, { ...base, [key]: low });
      const highBuffer = render(pattern, 56, 56, { ...base, [key]: high });
      expect(equalBuffers(lowBuffer, highBuffer), `${pattern.name}: ${key} had no influence`).toBe(false);
    },
  );

  it('proves multiplicative granularity increases static-pattern canvas density', () => {
    for (const [pattern, base] of [
      [anodizedInterferenceBands, ANODIZED_DEFAULTS],
      [chromaticPenumbraLattice, PENUMBRA_DEFAULTS],
    ] as Array<[PatternGenerator, ParamMap]>) {
      const low = render(pattern, 96, 96, { ...base, granularity: 0.65 });
      const high = render(pattern, 96, 96, { ...base, granularity: 2 });
      expect(equalBuffers(low, high)).toBe(false);
      expect(edgeActivity(high, 96, 96), `${pattern.name}: higher granularity did not raise density`)
        .toBeGreaterThan(edgeActivity(low, 96, 96));
    }
  });

  it('proves the GPU patterns fold granularity by multiplication and their CPU fallbacks change', () => {
    for (const [pattern, base, frequencyKey] of [
      [seaSurfaceSunglint, SUNGLINT_DEFAULTS, 'u_waveFrequency'],
      [frostThawWindows, FROST_DEFAULTS, 'u_cellFrequency'],
    ] as Array<[PatternGenerator, ParamMap, string]>) {
      const lowOptions: PatternOptions = {
        width: 96,
        height: 96,
        rand: createRandom(1),
        colorScheme: SCHEME,
        params: { ...base, granularity: 0.5 },
      };
      const highOptions: PatternOptions = { ...lowOptions, params: { ...base, granularity: 2 } };
      const lowUniform = pattern.gpu!.buildUniforms!(lowOptions)[frequencyKey] as number;
      const highUniform = pattern.gpu!.buildUniforms!(highOptions)[frequencyKey] as number;
      expect(highUniform / lowUniform).toBeCloseTo(4, 10);
      expect(equalBuffers(
        render(pattern, 96, 96, lowOptions.params),
        render(pattern, 96, 96, highOptions.params),
      )).toBe(false);
    }
  });

  it('keeps oxide colors as repeating terraces over directional metal, not a one-way gradient', () => {
    const oxideScheme: ColorScheme = {
      id: 'user:oxide-order',
      name: 'oxide order',
      palette: ['#050505', '#ef3030', '#34d05a', '#3b62e8'],
    };
    const width = 192;
    const height = 64;
    const buffer = render(anodizedInterferenceBands, width, height, ANODIZED_DEFAULTS, oxideScheme);
    const sequence: number[] = [];
    const y = Math.floor(height / 2);
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const channels = [buffer[index], buffer[index + 1], buffer[index + 2]];
      const dominant = channels.indexOf(Math.max(...channels));
      if (sequence.at(-1) !== dominant) sequence.push(dominant);
    }
    expect(sequence.length).toBeGreaterThan(8);
    expect(new Set(sequence).size).toBeGreaterThanOrEqual(3);
    expect(sequence.length).toBeGreaterThan(new Set(sequence).size * 2);
  });

  it('makes the frozen 0.8 to 1.1 brush-density change visibly denser and directionally attributable', () => {
    const width = 192;
    const height = 128;
    const brushedMetalScheme: ColorScheme = {
      id: 'user:brushed-metal-isolation',
      name: 'Brushed metal isolation',
      palette: ['#20242a', '#8c929a', '#8c929a', '#8c929a'],
    };
    const baseline = render(
      anodizedInterferenceBands,
      width,
      height,
      ANODIZED_DEFAULTS,
      brushedMetalScheme,
    );
    const denser = render(anodizedInterferenceBands, width, height, {
      ...ANODIZED_DEFAULTS,
      brushDensity: ANODIZED_NONDEFAULTS.brushDensity,
    }, brushedMetalScheme);
    const baselineEnergy = directionalGradientEnergy(baseline, width, height);
    const denserEnergy = directionalGradientEnergy(denser, width, height);
    expect(meanAbsoluteRgbDelta(baseline, denser)).toBeGreaterThan(8);
    expect(changedPixelRatio(baseline, denser)).toBeGreaterThan(0.75);
    expect(baselineEnergy.vertical).toBeGreaterThan(baselineEnergy.horizontal * 1.7);
    expect(denserEnergy.vertical).toBeGreaterThan(baselineEnergy.vertical * 1.35);
  });

  it('keeps the exact frozen sea states visibly wavy with sparse, spatially irregular glints at g1 and g3', () => {
    for (const [state, params] of [
      ['default', SUNGLINT_DEFAULTS],
      ['nondefault', SUNGLINT_NONDEFAULTS],
    ] as const) {
      for (const granularity of [1, 3]) {
        const width = 240;
        const height = 160;
        const buffer = render(seaSurfaceSunglint, width, height, { ...params, granularity });
        const stats = sunglintStats(buffer, width, height);
        expect(stats.seaLumaSpread, `${state} g${granularity}: flat sea`).toBeGreaterThan(10);
        expect(stats.brightRatio, `${state} g${granularity}: no glints`).toBeGreaterThan(0.002);
        expect(stats.brightRatio, `${state} g${granularity}: glints not sparse`).toBeLessThan(0.09);
        expect(
          stats.emptyBlocks,
          `${state} g${granularity}: uniform glint lattice (${JSON.stringify(stats)})`,
        ).toBeGreaterThan(0);
        expect(stats.maxBlockRatio, `${state} g${granularity}: no localized glint groups`)
          .toBeGreaterThan(stats.brightRatio * 1.8);
      }
    }
  });

  it('keeps frozen frost openings materially clear, rounded, and footprint-stable at g3', () => {
    const width = 360;
    const height = 240;
    const g1 = frostWindowStats(
      render(frostThawWindows, width, height, { ...FROST_NONDEFAULTS, granularity: 1 }),
      width,
      height,
    );
    const g3 = frostWindowStats(
      render(frostThawWindows, width, height, { ...FROST_NONDEFAULTS, granularity: 3 }),
      width,
      height,
    );
    expect(g1.darkRatio).toBeGreaterThan(0.05);
    expect(g3.darkRatio).toBeGreaterThan(0.045);
    expect(Math.abs(g1.darkRatio - g3.darkRatio)).toBeLessThan(0.025);
    expect(g1.solidInteriorRatio).toBeGreaterThan(0.75);
    expect(g3.solidInteriorRatio).toBeGreaterThan(0.3);
  });

  it('makes frost window scale and edge feather visually causal at a diagnostic open phase', () => {
    const diagnostic = { ...FROST_DEFAULTS, thawPhase: Math.PI / 2 };
    const baseline = render(frostThawWindows, 240, 160, diagnostic);
    const smaller = render(frostThawWindows, 240, 160, {
      ...diagnostic,
      windowScale: FROST_NONDEFAULTS.windowScale,
    });
    const sharper = render(frostThawWindows, 240, 160, {
      ...diagnostic,
      edgeFeather: FROST_NONDEFAULTS.edgeFeather,
    });
    expect(meanAbsoluteRgbDelta(baseline, smaller)).toBeGreaterThan(2);
    expect(meanAbsoluteRgbDelta(baseline, sharper)).toBeGreaterThan(0.8);
  });

  it('forms genuine multi-light penumbra overlap colors behind registered occluders', () => {
    const lightScheme: ColorScheme = {
      id: 'user:penumbra-lights',
      name: 'penumbra lights',
      palette: ['#020202', '#ff2000', '#00ef30', '#2040ff', '#d8d8d8'],
    };
    const buffer = render(
      chromaticPenumbraLattice,
      128,
      128,
      { ...PENUMBRA_DEFAULTS, granularity: 0.8 },
      lightScheme,
    );
    let twoChannelOverlap = 0;
    for (let index = 0; index < buffer.length; index += 4) {
      const active = [buffer[index], buffer[index + 1], buffer[index + 2]]
        .filter((channel) => channel > 28).length;
      const nearWhite = Math.min(buffer[index], buffer[index + 1], buffer[index + 2]) > 75;
      if (active >= 2 && !nearWhite) twoChannelOverlap++;
    }
    expect(twoChannelOverlap).toBeGreaterThan(20);
  });

  it('moves both CPU fallbacks and closes their loop endpoints exactly', () => {
    const seaStart = render(seaSurfaceSunglint, 80, 64, SUNGLINT_DEFAULTS);
    const seaMoved = render(seaSurfaceSunglint, 80, 64, { ...SUNGLINT_DEFAULTS, wavePhase: 1.35 });
    const seaEnd = render(seaSurfaceSunglint, 80, 64, { ...SUNGLINT_DEFAULTS, wavePhase: TWO_PI });
    expect(equalBuffers(seaStart, seaMoved)).toBe(false);
    expect(equalBuffers(seaStart, seaEnd)).toBe(true);
    expect(equalBuffers(
      render(seaSurfaceSunglint, 80, 64, { ...SUNGLINT_DEFAULTS, wavePhase: -0.01 }),
      render(seaSurfaceSunglint, 80, 64, { ...SUNGLINT_DEFAULTS, wavePhase: TWO_PI - 0.01 }),
    )).toBe(true);

    const frostClosed = render(frostThawWindows, 80, 64, FROST_DEFAULTS);
    const frostOpen = render(frostThawWindows, 80, 64, { ...FROST_DEFAULTS, thawPhase: Math.PI });
    const frostReverse = render(frostThawWindows, 80, 64, { ...FROST_DEFAULTS, thawPhase: -Math.PI });
    const frostEnd = render(frostThawWindows, 80, 64, { ...FROST_DEFAULTS, thawPhase: TWO_PI });
    expect(equalBuffers(frostClosed, frostOpen)).toBe(false);
    expect(equalBuffers(frostOpen, frostReverse)).toBe(true);
    expect(equalBuffers(frostClosed, frostEnd)).toBe(true);
    expect(equalBuffers(
      render(frostThawWindows, 80, 64, { ...FROST_DEFAULTS, thawPhase: -0.01 }),
      render(frostThawWindows, 80, 64, { ...FROST_DEFAULTS, thawPhase: TWO_PI - 0.01 }),
    )).toBe(true);
  });

  it('keeps the exact frozen host sequences moving through one traversal per loop', () => {
    for (const params of [SUNGLINT_DEFAULTS, SUNGLINT_NONDEFAULTS]) {
      const resolved = [0, 1, 2, 3, 4]
        .map((timeSec) => resolveAt(seaSurfaceSunglint, params, timeSec));
      const base = params.wavePhase;
      expect(resolved.map((frame) => frame.wavePhase)).toEqual([
        base - Math.PI,
        base - Math.PI / 2,
        base,
        base + Math.PI / 2,
        base - Math.PI,
      ]);
      const frames = resolved.map((frame) => render(seaSurfaceSunglint, 128, 80, frame));
      expect(equalBuffers(frames[0], frames[4])).toBe(true);
      expect(equalBuffers(frames[1], frames[3])).toBe(false);
      for (let index = 0; index < frames.length - 1; index++) {
        expect(equalBuffers(frames[index], frames[index + 1])).toBe(false);
      }
    }

    for (const params of [FROST_DEFAULTS, FROST_NONDEFAULTS]) {
      const resolved = [0, 1, 2, 3, 4]
        .map((timeSec) => resolveAt(frostThawWindows, params, timeSec));
      const base = params.thawPhase;
      expect(resolved.map((frame) => frame.thawPhase)).toEqual([
        base,
        base + Math.PI / 2,
        base - Math.PI,
        base - Math.PI / 2,
        base,
      ]);
      expect(resolved.map((frame) => frostThawWindows.gpu!.buildUniforms!({
        width: 160,
        height: 96,
        rand: createRandom(4977),
        colorScheme: SCHEME,
        params: frame,
      }).u_thawPhase)).toEqual(resolved.map((frame) => frame.thawPhase));
      const frames = resolved.map((frame) => render(frostThawWindows, 160, 96, frame));
      expect(equalBuffers(frames[0], frames[4])).toBe(true);
      expect(equalBuffers(frames[0], frames[2])).toBe(false);
      expect(equalBuffers(frames[1], frames[3])).toBe(false);
      for (let index = 0; index < frames.length - 1; index++) {
        expect(equalBuffers(frames[index], frames[index + 1])).toBe(false);
      }
    }

    const defaultResolved = [0, 1, 2, 3, 4]
      .map((timeSec) => resolveAt(frostThawWindows, FROST_DEFAULTS, timeSec));
    const defaultFrames = defaultResolved
      .map((frame) => render(frostThawWindows, 160, 96, frame));
    expect(frostOpeningAtPhase(defaultResolved[0].thawPhase)).toBe(0);
    expect(frostOpeningAtPhase(defaultResolved[2].thawPhase)).toBe(1);
    expect(meanAbsoluteRgbDelta(defaultFrames[0], defaultFrames[1])).toBeGreaterThan(3);
  });

  it('has one frost thaw maximum and one refreeze minimum without a hidden plateau', () => {
    const sampleCount = 64;
    for (const params of [FROST_DEFAULTS, FROST_NONDEFAULTS]) {
      const openings = Array.from({ length: sampleCount + 1 }, (_, index) => (
        frostOpeningAtPhase(
          resolveAt(frostThawWindows, params, index * 4 / sampleCount).thawPhase,
        )
      ));
      const uniqueLoopSamples = openings.slice(0, -1);
      expect(countCircularExtrema(uniqueLoopSamples)).toEqual({ maxima: 1, minima: 1 });
      for (let index = 0; index < uniqueLoopSamples.length; index++) {
        expect(uniqueLoopSamples[index]).not.toBe(
          uniqueLoopSamples[(index + 1) % uniqueLoopSamples.length],
        );
      }
      expect(openings[0]).toBe(openings[sampleCount]);
    }

    const defaultOpenings = Array.from({ length: sampleCount + 1 }, (_, index) => (
      frostOpeningAtPhase(
        resolveAt(frostThawWindows, FROST_DEFAULTS, index * 4 / sampleCount).thawPhase,
      )
    ));
    expect(defaultOpenings[0]).toBe(0);
    expect(defaultOpenings[sampleCount / 2]).toBe(1);
    expect(defaultOpenings.slice(1, sampleCount / 2 + 1).every(
      (opening, index) => opening > defaultOpenings[index],
    )).toBe(true);
    expect(defaultOpenings.slice(sampleCount / 2 + 1).every(
      (opening, index) => opening < defaultOpenings[index + sampleCount / 2],
    )).toBe(true);
    expect(defaultOpenings[sampleCount / 4])
      .toBeGreaterThan(defaultOpenings[sampleCount * 3 / 4]);

    const renderedDarkRatios = Array.from({ length: 17 }, (_, index) => {
      const width = 160;
      const height = 96;
      const frame = render(
        frostThawWindows,
        width,
        height,
        resolveAt(frostThawWindows, FROST_DEFAULTS, index / 4),
      );
      return frostWindowStats(frame, width, height).darkRatio;
    });
    expect(renderedDarkRatios.slice(1, 9).every(
      (ratio, index) => ratio > renderedDarkRatios[index],
    )).toBe(true);
    expect(renderedDarkRatios.slice(9).every(
      (ratio, index) => ratio < renderedDarkRatios[index + 8],
    )).toBe(true);
  });

  it('keeps the frost loop seam and the internal saw reset continuous', () => {
    const coarseEpsilon = 0.1;
    const fineEpsilon = 0.01;
    for (const params of [FROST_DEFAULTS, FROST_NONDEFAULTS]) {
      expect(resolveAt(frostThawWindows, params, 0).thawPhase)
        .toBe(resolveAt(frostThawWindows, params, 4).thawPhase);
      expect(frostOpeningAtPhase(params.thawPhase + Math.PI))
        .toBeCloseTo(frostOpeningAtPhase(params.thawPhase - Math.PI), 14);

      for (const boundary of [0, 2]) {
        const exactOpening = frostOpeningAtPhase(
          resolveAt(frostThawWindows, params, boundary).thawPhase,
        );
        for (const direction of [-1, 1]) {
          const coarseOpening = frostOpeningAtPhase(resolveAt(
            frostThawWindows,
            params,
            boundary + direction * coarseEpsilon,
          ).thawPhase);
          const fineOpening = frostOpeningAtPhase(resolveAt(
            frostThawWindows,
            params,
            boundary + direction * fineEpsilon,
          ).thawPhase);
          expect(Math.abs(fineOpening - exactOpening))
            .toBeLessThan(Math.abs(coarseOpening - exactOpening));
        }
      }
    }

    for (const boundary of [0, 2]) {
      const before = render(
        frostThawWindows,
        160,
        96,
        resolveAt(frostThawWindows, FROST_DEFAULTS, boundary - fineEpsilon),
      );
      const after = render(
        frostThawWindows,
        160,
        96,
        resolveAt(frostThawWindows, FROST_DEFAULTS, boundary + fineEpsilon),
      );
      expect(meanAbsoluteRgbDelta(before, after)).toBeLessThan(0.2);
    }
  });

  it('keeps sparse sunglint analytic and frost thaw geometric in the fragment sources', async () => {
    const seaSource = stripGlslComments(await seaSurfaceSunglint.gpu!.loadFragSource());
    expect(seaSource).toContain('patternFragCoord()');
    expect(seaSource).toContain('waveNormal');
    expect(seaSource).toContain('slopeError');
    expect(seaSource).toContain('breakerGate');
    expect(seaSource).toContain('u_glintThreshold');
    expect(seaSource).not.toMatch(/\b(?:fbm|noise2d|hash21|hash22)\s*\(/);
    const seaBuffer = render(seaSurfaceSunglint, 128, 96, SUNGLINT_DEFAULTS);
    let brightGlints = 0;
    for (let index = 0; index < seaBuffer.length; index += 4) {
      if (Math.max(seaBuffer[index], seaBuffer[index + 1], seaBuffer[index + 2]) > 120) {
        brightGlints++;
      }
    }
    const glintRatio = brightGlints / (128 * 96);
    expect(glintRatio).toBeGreaterThan(0.001);
    expect(glintRatio).toBeLessThan(0.25);

    const frostSource = stripGlslComments(await frostThawWindows.gpu!.loadFragSource());
    expect(frostSource).toContain('patternFragCoord()');
    expect(frostSource).toContain('roundedBoxSdf');
    expect(frostSource).toContain('branchMask');
    expect(frostSource).toContain('fract(u_thawPhase / FTW_TWO_PI) * FTW_TWO_PI');
    expect(frostSource).toContain('0.5 - 0.5 * cos(phase)');
    expect(frostSource).toContain('sin(phase) * cosineThaw');
    expect(frostSource).toContain('float opening = sqrt(thaw)');
    expect(frostSource).toContain('branchMask * 0.08');
    expect(frostSource).toContain('outColor = vec4(rgb, 1.0)');
  });

  it.each([seaSurfaceSunglint, frostThawWindows])(
    '$0 exposes a lazy, finite, host-motion-only GPU contract',
    async (pattern) => {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      expect(typeof pattern.generate).toBe('function');
      const source = stripGlslComments(await pattern.gpu!.loadFragSource());
      expect(source).toMatch(/void\s+main\s*\(\s*\)/);
      expect(source).toContain('patternFragCoord()');
      expect(source).toContain('u_modActive == 0.0');
      expect(source).not.toContain('u_timeSec');

      const options: PatternOptions = {
        width: 96,
        height: 64,
        rand: createRandom(8),
        colorScheme: SCHEME,
        params: defaultsOf(pattern),
      };
      const first = pattern.gpu!.buildUniforms!(options);
      const second = pattern.gpu!.buildUniforms!(options);
      expect(first).toEqual(second);
      const declarations = new Set(
        [...source.matchAll(/uniform\s+(?:lowp\s+|mediump\s+|highp\s+)?(?:float|int|vec[234]|mat[234])\s+(u_[A-Za-z0-9_]+)/g)]
          .map((match) => match[1]),
      );
      expect(Object.keys(first).sort()).toEqual([...declarations].sort());
      for (const value of Object.values(first)) {
        const components = typeof value === 'number' ? [value] : value;
        expect(components.length).toBeGreaterThan(0);
        expect(components.every((component) => Number.isFinite(component))).toBe(true);
      }
    },
  );
});
