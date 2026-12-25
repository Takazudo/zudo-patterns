import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  resolveModulatedParams,
  type ColorScheme,
  type ParamDef,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { boxFractal } from '../box-fractal.js';
import { cliffordAttractor } from '../clifford-attractor.js';
import {
  CLIFFORD_FAMILY_CURVES,
  CLIFFORD_MAX_FAMILY_CURVES,
  CLIFFORD_MAX_SAMPLES,
  cliffordTorusProjection,
  resolveCliffordSampleBudget,
  sampleCliffordTorus4d,
} from '../clifford-torus-projection.js';
import {
  CONFORMAL_MAX_INVERSE_ITERATIONS,
  conformalSquareDiskFlow,
  invertConformalSquareDiskPoint,
  mapConformalSquareDiskPoint,
  resolveConformalMapAmount,
  resolveConformalPreviewGuideAmount,
} from '../conformal-square-disk-flow.js';
import { contourBandScroll } from '../contour-band-scroll.js';
import { hyperbolicDiskLattice } from '../hyperbolic-disk-lattice.js';
import { lissajousWeave } from '../lissajous-weave.js';
import {
  MOBIUS_MAX_LONGITUDINAL_SEGMENTS,
  MOBIUS_MAX_TRANSVERSE_SEGMENTS,
  MOBIUS_SHADER_MAX_SAMPLES,
  canonicalMobiusPhase,
  mobiusConveyorStripeCenter,
  mobiusRibbonConveyor,
  resolveMobiusTessellation,
  sampleMobiusRibbonPoint,
} from '../mobius-ribbon-conveyor.js';
import {
  QUATERNION_JULIA_MAX_ITERATIONS,
  iterateQuaternionJulia,
  quaternionJuliaSlice,
  resolveQuaternionJuliaConstant,
  resolveQuaternionSliceScale,
  sampleQuaternionSlicePlane,
} from '../quaternion-julia-slice.js';
import { radialPolarGrid } from '../radial-polar-grid.js';
import { shaderInspired40B08 } from '../registry/shader-inspired40-b08.js';
import { ribbonBands } from '../ribbon-bands.js';
import { rotatingTrefoilKnot } from '../rotating-trefoil-knot.js';

type ParamMap = Record<string, number>;

const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;
const EXACT_CARRIER_LIMIT = TWO_PI;

const FULL_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b08-full',
  name: 'Shader Inspired 40 b08 Full',
  palette: [
    '#eef0e8',
    '#17243c',
    '#285a76',
    '#3c8976',
    '#b4a34c',
    '#d06d52',
    '#86538e',
    '#20152f',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b08-minimum',
  name: 'Shader Inspired 40 b08 Minimum',
  palette: ['#f2eee4', '#273c65'],
};

const SHORT_CYCLIC_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b08-short-cyclic',
  name: 'Shader Inspired 40 b08 Short Cyclic',
  palette: ['#f2eee4', '#273c65', '#d06d52'],
};

const PATTERNS = [
  cliffordTorusProjection,
  quaternionJuliaSlice,
  mobiusRibbonConveyor,
  conformalSquareDiskFlow,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'clifford-torus-projection': {
    sampleDensity: 180,
    tubeRadius: 0.025,
    projectionAngle: 35,
    phaseColor: 0.8,
    granularity: 1,
  },
  'quaternion-julia-slice': {
    iterationLimit: 28,
    sliceW: 0.35,
    bailout: 4,
    contourBands: 9,
    granularity: 1,
  },
  'mobius-ribbon-conveyor': {
    ribbonWidth: 0.32,
    twistDepth: 0.8,
    perspective: 0.65,
    conveyorPhase: 0,
    granularity: 1,
  },
  'conformal-square-disk-flow': {
    gridDensity: 18,
    mappingStrength: 0.9,
    lineWidth: 1.2,
    mapPhase: 0,
    granularity: 1,
  },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'clifford-torus-projection': {
    sampleDensity: 288,
    tubeRadius: 0.047,
    projectionAngle: 68,
    phaseColor: 0.25,
    granularity: 1.45,
  },
  'quaternion-julia-slice': {
    iterationLimit: 44,
    sliceW: -0.4,
    bailout: 6.5,
    contourBands: 14,
    granularity: 1.45,
  },
  'mobius-ribbon-conveyor': {
    ribbonWidth: 0.52,
    twistDepth: 0.25,
    perspective: 1.1,
    conveyorPhase: Math.PI,
    granularity: 1.65,
  },
  'conformal-square-disk-flow': {
    gridDensity: 29,
    mappingStrength: 0.25,
    lineWidth: 2.7,
    mapPhase: 1.5708,
    granularity: 1.45,
  },
};

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function render(
  pattern: PatternGenerator,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  width = 64,
  height = 52,
  seed = 4983,
  colorScheme: ColorScheme = FULL_SCHEME,
): Rendered {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    ...(params ? { params: { ...params } } : {}),
  });
  return {
    width,
    height,
    data: ctx.getImageData(0, 0, width, height).data as unknown as Uint8ClampedArray,
  };
}

function digest(rendered: Rendered): string {
  return createHash('sha256').update(rendered.data).digest('hex');
}

function colorKey(data: Uint8ClampedArray, index: number): number {
  return (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
}

function uniqueColorCount(rendered: Rendered, stopAt = 64): number {
  const colors = new Set<number>();
  for (let index = 0; index < rendered.data.length; index += 4) {
    colors.add(colorKey(rendered.data, index));
    if (colors.size >= stopAt) break;
  }
  return colors.size;
}

interface OccupiedBounds {
  readonly width: number;
  readonly height: number;
}

function occupiedBounds(rendered: Rendered, minimumRgbDelta: number): OccupiedBounds {
  const background = [rendered.data[0], rendered.data[1], rendered.data[2]] as const;
  let minX = rendered.width;
  let minY = rendered.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const index = (y * rendered.width + x) * 4;
      const delta = Math.abs(rendered.data[index] - background[0])
        + Math.abs(rendered.data[index + 1] - background[1])
        + Math.abs(rendered.data[index + 2] - background[2]);
      if (delta <= minimumRgbDelta) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  expect(maxX).toBeGreaterThanOrEqual(minX);
  expect(maxY).toBeGreaterThanOrEqual(minY);
  return { width: maxX - minX + 1, height: maxY - minY + 1 };
}

function countLargeContrastIslands(
  rendered: Rendered,
  minimumRgbDelta: number,
  minimumPixels: number,
): number {
  const background = [rendered.data[0], rendered.data[1], rendered.data[2]] as const;
  const pixelCount = rendered.width * rendered.height;
  const active = new Uint8Array(pixelCount);
  const visited = new Uint8Array(pixelCount);
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const index = pixel * 4;
    const delta = Math.abs(rendered.data[index] - background[0])
      + Math.abs(rendered.data[index + 1] - background[1])
      + Math.abs(rendered.data[index + 2] - background[2]);
    if (delta > minimumRgbDelta) active[pixel] = 1;
  }
  let largeIslands = 0;
  const queue = new Int32Array(pixelCount);
  for (let start = 0; start < pixelCount; start++) {
    if (!active[start] || visited[start]) continue;
    let head = 0;
    let tail = 1;
    let size = 0;
    queue[0] = start;
    visited[start] = 1;
    while (head < tail) {
      const pixel = queue[head++];
      size++;
      const x = pixel % rendered.width;
      const y = Math.floor(pixel / rendered.width);
      const neighbors = [
        x > 0 ? pixel - 1 : -1,
        x + 1 < rendered.width ? pixel + 1 : -1,
        y > 0 ? pixel - rendered.width : -1,
        y + 1 < rendered.height ? pixel + rendered.width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor >= 0 && active[neighbor] && !visited[neighbor]) {
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    if (size >= minimumPixels) largeIslands++;
  }
  return largeIslands;
}

const OVERSAMPLE_CROP_SIZE = 400;
const STRUCTURE_EDGE_THRESHOLDS = [24, 90, 210] as const;

interface CenterCropStructure {
  readonly edgeFine: number;
  readonly edgeMedium: number;
  readonly edgeStrong: number;
  readonly meanNeighborDelta: number;
  readonly nonModalCoverage: number;
}

/**
 * Measure only the centered 400px crop used by the integration oversample
 * audit. Multiple edge thresholds plus modal-color coverage keep the proof
 * sensitive to both pitch and the extent of the projected domain.
 */
function centerCropStructure(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  minimumVisibleDelta = 0,
): CenterCropStructure {
  if (size < OVERSAMPLE_CROP_SIZE || (size - OVERSAMPLE_CROP_SIZE) % 2 !== 0) {
    throw new Error(`unsupported centered crop size: ${size}`);
  }
  const rendered = render(
    pattern,
    { ...DEFAULTS[pattern.name], granularity },
    size,
    size,
    4983,
  );
  const offset = (size - OVERSAMPLE_CROP_SIZE) / 2;
  const edgeCounts = STRUCTURE_EDGE_THRESHOLDS.map(() => 0);
  const colorCounts = new Map<number, number>();
  let neighborDelta = 0;

  const compare = (first: number, second: number): void => {
    const delta = Math.abs(rendered.data[first] - rendered.data[second])
      + Math.abs(rendered.data[first + 1] - rendered.data[second + 1])
      + Math.abs(rendered.data[first + 2] - rendered.data[second + 2]);
    const visibleDelta = delta > minimumVisibleDelta ? delta : 0;
    neighborDelta += visibleDelta;
    for (let index = 0; index < STRUCTURE_EDGE_THRESHOLDS.length; index++) {
      if (visibleDelta > STRUCTURE_EDGE_THRESHOLDS[index]) edgeCounts[index]++;
    }
  };

  for (let y = 0; y < OVERSAMPLE_CROP_SIZE; y++) {
    for (let x = 0; x < OVERSAMPLE_CROP_SIZE; x++) {
      const sourceX = x + offset;
      const sourceY = y + offset;
      const sourceIndex = (sourceY * size + sourceX) * 4;
      const backgroundDelta = Math.abs(rendered.data[sourceIndex] - rendered.data[0])
        + Math.abs(rendered.data[sourceIndex + 1] - rendered.data[1])
        + Math.abs(rendered.data[sourceIndex + 2] - rendered.data[2]);
      const key = backgroundDelta > minimumVisibleDelta
        ? colorKey(rendered.data, sourceIndex)
        : colorKey(rendered.data, 0);
      colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
      if (x + 1 < OVERSAMPLE_CROP_SIZE) compare(sourceIndex, sourceIndex + 4);
      if (y + 1 < OVERSAMPLE_CROP_SIZE) compare(sourceIndex, sourceIndex + size * 4);
    }
  }

  const pairCount = 2 * OVERSAMPLE_CROP_SIZE * (OVERSAMPLE_CROP_SIZE - 1);
  const pixelCount = OVERSAMPLE_CROP_SIZE * OVERSAMPLE_CROP_SIZE;
  let modalCount = 0;
  for (const count of colorCounts.values()) modalCount = Math.max(modalCount, count);
  return {
    edgeFine: edgeCounts[0] / pairCount,
    edgeMedium: edgeCounts[1] / pairCount,
    edgeStrong: edgeCounts[2] / pairCount,
    meanNeighborDelta: neighborDelta / (pairCount * 765),
    nonModalCoverage: 1 - modalCount / pixelCount,
  };
}

function relativeStructureError(
  reference: CenterCropStructure,
  candidate: CenterCropStructure,
): number {
  const keys = Object.keys(reference) as Array<keyof CenterCropStructure>;
  return keys.reduce(
    (sum, key) => sum + Math.abs(candidate[key] - reference[key])
      / Math.max(1e-6, reference[key]),
    0,
  ) / keys.length;
}

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const def = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}.${key}`).toBeDefined();
  return def!;
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 120,
    height: 80,
    rand: createRandom(4983),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  };
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function expectPointClose(
  actual: { x: number; y: number; z: number },
  expected: { x: number; y: number; z: number },
): void {
  expect(actual.x).toBeCloseTo(expected.x, 11);
  expect(actual.y).toBeCloseTo(expected.y, 11);
  expect(actual.z).toBeCloseTo(expected.z, 11);
}

describe('shader-inspired40-b08 direct contract (#4983)', () => {
  it('exports exactly the four owned concepts in issue order', () => {
    expect(shaderInspired40B08).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'clifford-torus-projection',
      'quaternion-julia-slice',
      'mobius-ribbon-conveyor',
      'conformal-square-disk-flow',
    ]);
  });

  it('declares the frozen schemes and inferred kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      schemeMode: pattern.schemeMode,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
    }))).toEqual([
      { name: 'clifford-torus-projection', schemeMode: 'cyclic', kind: 'static' },
      { name: 'quaternion-julia-slice', schemeMode: 'cyclic', kind: 'static' },
      { name: 'mobius-ribbon-conveyor', schemeMode: 'cyclic', kind: 'animated' },
      { name: 'conformal-square-disk-flow', schemeMode: 'indexed', kind: 'animated' },
    ]);
    expect(cliffordTorusProjection.animatable).toBeUndefined();
    expect(cliffordTorusProjection.gpu).toBeUndefined();
    expect(quaternionJuliaSlice.animatable).toBeUndefined();
    expect(quaternionJuliaSlice.gpu).toBeUndefined();
  });

  it('pins the canonical seven-slot cyclic GPU palette recipe in the Möbius CPU fallback', () => {
    const source = readFileSync(
      new URL('../mobius-ribbon-conveyor.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain(
      'const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);',
    );
    expect(source).toContain(
      'while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);',
    );
    expect(source).toContain('const [r, g, bColor] = fg[positiveIndex(cell.colorIndex, fg.length)];');
    expect(source).not.toContain('const colors = fgColors.length > 0 ? fgColors : [bg];');

    const rendered = render(
      mobiusRibbonConveyor,
      DEFAULTS[mobiusRibbonConveyor.name],
      72,
      56,
      4365,
      SHORT_CYCLIC_SCHEME,
    );
    expect(uniqueColorCount(rendered)).toBeGreaterThan(2);
  });

  it('freezes every descriptor default and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      expect(Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
      ), pattern.name).toEqual(DEFAULTS[pattern.name]);
      expect(getDef(pattern, 'granularity')).toMatchObject({
        type: 'slider',
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }
  });

  it('uses canonical host motion, requested waveforms, and exact loop depths', () => {
    expect(getDef(mobiusRibbonConveyor, 'conveyorPhase')).toMatchObject({
      type: 'slider',
      min: -EXACT_CARRIER_LIMIT,
      max: EXACT_CARRIER_LIMIT,
      step: 0.001,
      defaultValue: 0,
    });
    expect(mobiusRibbonConveyor.defaultModulations?.conveyorPhase).toEqual({
      paramKey: 'conveyorPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    expect(getDef(conformalSquareDiskFlow, 'mapPhase')).toMatchObject({
      type: 'slider', min: -CARRIER_LIMIT, max: CARRIER_LIMIT, step: 0.001, defaultValue: 0,
    });
    expect(conformalSquareDiskFlow.defaultModulations?.mapPhase).toEqual({
      paramKey: 'mapPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    for (const pattern of [mobiusRibbonConveyor, conformalSquareDiskFlow]) {
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.perfScore).toBeDefined();
    }
  });

  it.each(PATTERNS)('$name is repeatable through randomized and explicit CPU fallbacks', (pattern) => {
    expect(digest(render(pattern, undefined, 60, 46, 193))).toBe(
      digest(render(pattern, undefined, 60, 46, 193)),
    );
    expect(digest(render(pattern, DEFAULTS[pattern.name], 60, 46, 211))).toBe(
      digest(render(pattern, DEFAULTS[pattern.name], 60, 46, 211)),
    );
  });

  it.each(PATTERNS)('$name renders opaque nonempty square/wide frames with a two-color scheme', (pattern) => {
    for (const [width, height] of [[56, 56], [92, 46]] as const) {
      const full = render(pattern, DEFAULTS[pattern.name], width, height, 227, FULL_SCHEME);
      const minimum = render(pattern, DEFAULTS[pattern.name], width, height, 227, MIN_SCHEME);
      expect(uniqueColorCount(full), `${pattern.name} full ${width}x${height}`).toBeGreaterThan(2);
      expect(uniqueColorCount(minimum), `${pattern.name} minimum ${width}x${height}`).toBeGreaterThan(1);
      expect(full.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    }
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baseline = render(pattern, DEFAULTS[pattern.name], 68, 54, 241);
        const changed = render(pattern, {
          ...DEFAULTS[pattern.name],
          [key]: value,
        }, 68, 54, 241);
        expect(digest(changed)).not.toBe(digest(baseline));
      });
    }
  }

  it('bounds work budgets while routing granularity through spatial scale', () => {
    const cliffordBudget = resolveCliffordSampleBudget(180);
    const cliffordHuge = resolveCliffordSampleBudget(1e9);
    expect(cliffordBudget).toEqual({
      samplesPerCurve: 180,
      curvesPerFamily: CLIFFORD_FAMILY_CURVES,
    });
    expect(cliffordHuge).toEqual({
      samplesPerCurve: CLIFFORD_MAX_SAMPLES,
      curvesPerFamily: CLIFFORD_MAX_FAMILY_CURVES,
    });
    expect(resolveCliffordSampleBudget(72).curvesPerFamily).toBe(CLIFFORD_FAMILY_CURVES);
    expect(resolveCliffordSampleBudget(288).curvesPerFamily).toBe(CLIFFORD_FAMILY_CURVES);

    expect(resolveQuaternionSliceScale(1.8) / resolveQuaternionSliceScale(0.55))
      .toBeCloseTo(1.8 / 0.55, 12);

    const mobiusLow = resolveMobiusTessellation(0.55);
    const mobiusHigh = resolveMobiusTessellation(1.8);
    const mobiusHuge = resolveMobiusTessellation(1e9);
    expect(mobiusHigh.longitudinalSegments).toBeGreaterThan(mobiusLow.longitudinalSegments);
    expect(mobiusHigh.transverseSegments).toBeGreaterThan(mobiusLow.transverseSegments);
    expect(mobiusHigh.shaderSamples).toBeGreaterThan(mobiusLow.shaderSamples);
    expect(mobiusHuge).toEqual({
      longitudinalSegments: MOBIUS_MAX_LONGITUDINAL_SEGMENTS,
      transverseSegments: MOBIUS_MAX_TRANSVERSE_SEGMENTS,
      shaderSamples: MOBIUS_SHADER_MAX_SAMPLES,
    });

    const conformalLow = conformalSquareDiskFlow.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[conformalSquareDiskFlow.name], granularity: 0.55,
    }));
    const conformalHigh = conformalSquareDiskFlow.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[conformalSquareDiskFlow.name], granularity: 1.8,
    }));
    expect(conformalLow.u_gridDensity).toBe(18);
    expect(conformalHigh.u_gridDensity).toBe(18);
    expect(conformalLow.u_granularity).toBe(0.55);
    expect(conformalHigh.u_granularity).toBe(1.8);
    const conformalHuge = conformalSquareDiskFlow.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[conformalSquareDiskFlow.name],
      gridDensity: 1e9,
      granularity: 1e9,
    }));
    expect(conformalHuge.u_gridDensity).toBe(36);
    expect(conformalHuge.u_granularity).toBe(5);
  });

  it('obeys MUL oversampling in deterministic 400px center-crop structure', () => {
    for (const pattern of [cliffordTorusProjection, conformalSquareDiskFlow]) {
      // Clifford deliberately keeps a sub-threshold full-frame orientation
      // scaffold in raw same-size high-granularity previews. Conformal likewise
      // keeps a sub-threshold context grid around an export-scaled primary and
      // gives the context boundary full visibility outside the centered crop.
      // Ignore those quiet guides here while measuring the exported primaries;
      // the integration suite retains its official 72-delta transition metric.
      const minimumVisibleDelta = pattern === cliffordTorusProjection ? 120 : 72;
      const direct = centerCropStructure(pattern, 400, 1, minimumVisibleDelta);
      expect(
        Object.values(direct).every((value) => value > 1e-6),
        `${pattern.name} reference metrics must all carry structure`,
      ).toBe(true);
      const mulError = relativeStructureError(
        direct,
        centerCropStructure(pattern, 1200, 3, minimumVisibleDelta),
      );
      const noneError = relativeStructureError(
        direct,
        centerCropStructure(pattern, 1200, 1, minimumVisibleDelta),
      );
      const divError = relativeStructureError(
        direct,
        centerCropStructure(pattern, 1200, 1 / 3, minimumVisibleDelta),
      );

      // Kept in the assertion label so a regression reports all three audit
      // values without introducing routine console output.
      const evidence = `${pattern.name}: MUL=${mulError.toFixed(6)}, `
        + `NONE=${noneError.toFixed(6)}, DIV=${divError.toFixed(6)}`;
      const maximumMulError = pattern === cliffordTorusProjection ? 0.05 : 0.02;
      expect(mulError, evidence).toBeLessThan(maximumMulError);
      expect(mulError, evidence).toBeLessThan(noneError * 0.35);
      expect(mulError, evidence).toBeLessThan(divError * 0.35);
    }
  }, 60_000);

  it('loads bounded lazy shaders with finite complete uniforms, transforms, and host-only motion', async () => {
    for (const pattern of [mobiusRibbonConveyor, conformalSquareDiskFlow]) {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);
      const declared = [...code.matchAll(/uniform\s+(?:float|vec2)\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      const uniforms = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      expect(Object.keys(uniforms).sort()).toEqual(declared);
      expect(Object.values(uniforms).every((value) => {
        const values = Array.isArray(value) ? value : [value];
        return values.length > 0 && values.every(Number.isFinite);
      })).toBe(true);
    }

    const mobiusSource = stripGlslComments(await mobiusRibbonConveyor.gpu!.loadFragSource());
    expect(mobiusSource).toContain('const int MBC_MAX_SAMPLES = 96;');
    // `sample` is reserved in GLSL ES 3.00 and fails on real ANGLE/D3D12
    // compilers, so pin both the bounded loop and its legal identifier.
    expect(mobiusSource).toMatch(
      /for\s*\(int sampleIndex = 0; sampleIndex < MBC_MAX_SAMPLES;/,
    );
    expect(mobiusSource).not.toMatch(/\bint\s+sample\b/);
    const conformalSource = stripGlslComments(await conformalSquareDiskFlow.gpu!.loadFragSource());
    expect(conformalSource).toContain('const int CSDF_INVERSE_ITERATIONS = 8;');
    expect(conformalSource).toMatch(/for\s*\(int iteration = 0; iteration < CSDF_INVERSE_ITERATIONS;/);
    expect(conformalSource).toContain(
      'float previewGuideAmount = clamp((u_granularity - 1.0) / 2.0, 0.0, 1.0);',
    );
    expect(conformalSource).toContain(
      'float previewDensity = min(160.0, density * u_granularity);',
    );
    expect(conformalSource).toContain('CSDF_CARRIER_LIMIT = CSDF_TWO_PI');
    expect(conformalSource).toContain(
      'CSDF_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine',
    );
    expect(conformalSource).toContain(
      'float amount = strength * (0.5 + csdfMapDrive(u_mapPhase) * 0.5);',
    );
    expect(conformalSource).not.toContain('boundedPhase');
    expect(conformalSource).toContain('baseTarget * u_granularity');
  });

  it('routes every GPU-backed control to a deterministic causal uniform', () => {
    const routes: Array<[
      PatternGenerator,
      Record<string, string>,
    ]> = [
      [mobiusRibbonConveyor, {
        ribbonWidth: 'u_ribbonWidth',
        twistDepth: 'u_twistDepth',
        perspective: 'u_perspective',
        conveyorPhase: 'u_conveyorPhase',
        granularity: 'u_sampleCount',
      }],
      [conformalSquareDiskFlow, {
        gridDensity: 'u_gridDensity',
        mappingStrength: 'u_mappingStrength',
        lineWidth: 'u_lineWidth',
        mapPhase: 'u_mapPhase',
        granularity: 'u_granularity',
      }],
    ];

    for (const [pattern, controlRoutes] of routes) {
      const baseline = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      expect(pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]))).toEqual(baseline);
      for (const [control, uniform] of Object.entries(controlRoutes)) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changed[uniform], `${pattern.name}.${control} GPU influence`).not.toBe(
          baseline[uniform],
        );
      }
    }
  });

  it('moves both CPU fallbacks and closes their four-second host loops exactly', () => {
    for (const [pattern, phaseKey] of [
      [mobiusRibbonConveyor, 'conveyorPhase'],
      [conformalSquareDiskFlow, 'mapPhase'],
    ] as const) {
      const defaults = DEFAULTS[pattern.name];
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
      expect(end[phaseKey]).toBe(start[phaseKey]);
      expect(digest(render(pattern, start, 72, 56, 263))).toBe(
        digest(render(pattern, end, 72, 56, 263)),
      );
      expect(digest(render(pattern, moving, 72, 56, 263))).not.toBe(
        digest(render(pattern, start, 72, 56, 263)),
      );
    }
  });

  it('keeps the Clifford samples on S3 as two closed transverse circle families', () => {
    for (const [u, v] of [[0.2, 0.7], [1.9, -0.3], [5.8, 3.1]] as const) {
      const point = sampleCliffordTorus4d(u, v);
      expect(point.reduce((sum, value) => sum + value * value, 0)).toBeCloseTo(1, 12);
      const uClosed = sampleCliffordTorus4d(u + TWO_PI, v);
      const vClosed = sampleCliffordTorus4d(u, v + TWO_PI);
      point.forEach((value, index) => {
        expect(uClosed[index]).toBeCloseTo(value, 12);
        expect(vClosed[index]).toBeCloseTo(value, 12);
      });
    }
    expect(sampleCliffordTorus4d(0.2, 0.7)).not.toEqual(sampleCliffordTorus4d(0.8, 0.7));
    expect(sampleCliffordTorus4d(0.2, 0.7)).not.toEqual(sampleCliffordTorus4d(0.2, 1.4));
  });

  it('retains a complete conformal preview domain while keeping the export-scaled primary', () => {
    expect(resolveConformalPreviewGuideAmount(0.2)).toBe(0);
    expect(resolveConformalPreviewGuideAmount(1)).toBe(0);
    expect(resolveConformalPreviewGuideAmount(2)).toBe(0.5);
    expect(resolveConformalPreviewGuideAmount(3)).toBe(1);
    expect(resolveConformalPreviewGuideAmount(1e9)).toBe(1);

    for (const params of [
      DEFAULTS[conformalSquareDiskFlow.name],
      CONTROL_CHANGES[conformalSquareDiskFlow.name],
    ]) {
      const granularityOne = occupiedBounds(render(conformalSquareDiskFlow, {
        ...params,
        granularity: 1,
      }, 300, 300, 42), 72);
      const granularityThree = occupiedBounds(render(conformalSquareDiskFlow, {
        ...params,
        granularity: 3,
      }, 300, 300, 42), 72);
      expect(granularityThree.width / granularityOne.width).toBeGreaterThan(0.8);
      expect(granularityThree.height / granularityOne.height).toBeGreaterThan(0.8);
    }
  });

  it('refines fixed Clifford rulings without rerouting them and retains a useful preview footprint', () => {
    const lowDensity = render(cliffordTorusProjection, {
      ...DEFAULTS[cliffordTorusProjection.name], sampleDensity: 72,
    }, 300, 300, 42);
    const highDensity = render(cliffordTorusProjection, {
      ...DEFAULTS[cliffordTorusProjection.name], sampleDensity: 288,
    }, 300, 300, 42);
    const lowBounds = occupiedBounds(lowDensity, 72);
    const highBounds = occupiedBounds(highDensity, 72);
    expect(Math.abs(highBounds.width - lowBounds.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(highBounds.height - lowBounds.height)).toBeLessThanOrEqual(2);
    expect(digest(highDensity)).not.toBe(digest(lowDensity));

    const granularityThree = occupiedBounds(render(cliffordTorusProjection, {
      ...DEFAULTS[cliffordTorusProjection.name], granularity: 3,
    }, 300, 300, 42), 16);
    expect(granularityThree.width / lowBounds.width).toBeGreaterThan(0.8);
    expect(granularityThree.height / lowBounds.height).toBeGreaterThan(0.8);
  });

  it('bounds genuine four-component Julia iteration and produces escape-density islands', () => {
    const bounded = iterateQuaternionJulia(
      [0.13, -0.21, 0.17, 0.35],
      [-0.47, 0.31, -0.28, -0.17],
      100000,
      4,
    );
    expect(bounded.iterations).toBeLessThanOrEqual(QUATERNION_JULIA_MAX_ITERATIONS);
    expect(Object.values(bounded).every((value) => typeof value === 'boolean' || Number.isFinite(value)))
      .toBe(true);
    const image = render(quaternionJuliaSlice, DEFAULTS[quaternionJuliaSlice.name], 88, 68, 281);
    expect(uniqueColorCount(image, 32)).toBeGreaterThanOrEqual(12);
  });

  it('keeps quaternion constants and frozen slice states in the spatial-island regime', () => {
    for (const angle of [0, 0.7, 1.9, 3.6, TWO_PI]) {
      const constant = resolveQuaternionJuliaConstant(angle);
      expect(constant.every((component) => Math.abs(component) > 0.1)).toBe(true);
      expect(Math.hypot(...constant)).toBeGreaterThan(0.68);
      expect(Math.hypot(...constant)).toBeLessThan(0.86);
    }

    const base = sampleQuaternionSlicePlane(0, 0, 0.1, 0.35);
    const alongX = sampleQuaternionSlicePlane(0.25, 0, 0.1, 0.35);
    const alongY = sampleQuaternionSlicePlane(0, 0.25, 0.1, 0.35);
    for (let component = 0; component < 4; component++) {
      expect(alongX[component]).not.toBe(base[component]);
      expect(alongY[component]).not.toBe(base[component]);
    }
    expect(sampleQuaternionSlicePlane(0, 0, 0.1, -0.4)[3]).toBe(-0.4);

    for (const params of [
      DEFAULTS[quaternionJuliaSlice.name],
      CONTROL_CHANGES[quaternionJuliaSlice.name],
    ]) {
      const image = render(quaternionJuliaSlice, params, 160, 120, 42);
      expect(uniqueColorCount(image, 48)).toBeGreaterThanOrEqual(24);
      expect(countLargeContrastIslands(image, 150, 35)).toBeGreaterThanOrEqual(2);
    }
  });

  it('satisfies the Möbius seam identity and maps one raw loop to the 4pi double cover', async () => {
    for (const [u, v] of [[0.31, 0.12], [2.2, -0.09], [5.4, 0.15]] as const) {
      expectPointClose(
        sampleMobiusRibbonPoint(u + TWO_PI, v, 0.8),
        sampleMobiusRibbonPoint(u, -v, 0.8),
      );
    }
    const u = 1.37;
    expect(mobiusConveyorStripeCenter(u, TWO_PI)).toBeCloseTo(
      -mobiusConveyorStripeCenter(u, 0),
      12,
    );
    expect(mobiusConveyorStripeCenter(u, -TWO_PI)).toBeCloseTo(
      mobiusConveyorStripeCenter(u, TWO_PI),
      12,
    );
    expect(canonicalMobiusPhase(-TWO_PI)).toBe(canonicalMobiusPhase(TWO_PI));

    const rawPhase = 0.73;
    const physicalPhase = rawPhase * 2;
    expect(mobiusConveyorStripeCenter(u, physicalPhase + TWO_PI)).toBeCloseTo(
      -mobiusConveyorStripeCenter(u, physicalPhase),
      12,
    );
    expect(mobiusConveyorStripeCenter(u, physicalPhase + TWO_PI * 2)).toBeCloseTo(
      mobiusConveyorStripeCenter(u, physicalPhase),
      12,
    );

    const rawStart = render(mobiusRibbonConveyor, {
      ...DEFAULTS[mobiusRibbonConveyor.name], conveyorPhase: 0,
    }, 96, 72, 293);
    const rawHalf = render(mobiusRibbonConveyor, {
      ...DEFAULTS[mobiusRibbonConveyor.name], conveyorPhase: Math.PI,
    }, 96, 72, 293);
    const rawEnd = render(mobiusRibbonConveyor, {
      ...DEFAULTS[mobiusRibbonConveyor.name], conveyorPhase: TWO_PI,
    }, 96, 72, 293);
    expect(digest(rawHalf)).not.toBe(digest(rawStart));
    expect(digest(rawEnd)).toBe(digest(rawStart));

    const uniforms = mobiusRibbonConveyor.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[mobiusRibbonConveyor.name], conveyorPhase: rawPhase,
    }));
    expect(uniforms.u_conveyorPhase).toBe(rawPhase);
    const source = stripGlslComments(await mobiusRibbonConveyor.gpu!.loadFragSource());
    expect(source).toContain('mbcCanonicalPhase(u_conveyorPhase * 2.0)');
  });

  it('uses an angle-preserving analytic square/disk map with a bounded inverse', () => {
    const amount = 0.9;
    const point = { x: 0.23, y: -0.31 };
    const epsilon = 1e-5;
    const xPlus = mapConformalSquareDiskPoint(point.x + epsilon, point.y, amount);
    const xMinus = mapConformalSquareDiskPoint(point.x - epsilon, point.y, amount);
    const yPlus = mapConformalSquareDiskPoint(point.x, point.y + epsilon, amount);
    const yMinus = mapConformalSquareDiskPoint(point.x, point.y - epsilon, amount);
    const tangentX = {
      x: (xPlus.x - xMinus.x) / (2 * epsilon),
      y: (xPlus.y - xMinus.y) / (2 * epsilon),
    };
    const tangentY = {
      x: (yPlus.x - yMinus.x) / (2 * epsilon),
      y: (yPlus.y - yMinus.y) / (2 * epsilon),
    };
    expect(tangentX.x * tangentY.x + tangentX.y * tangentY.y).toBeCloseTo(0, 8);
    expect(Math.hypot(tangentX.x, tangentX.y)).toBeCloseTo(
      Math.hypot(tangentY.x, tangentY.y),
      8,
    );

    const diagonalUnit = Math.SQRT1_2;
    const cardinal = mapConformalSquareDiskPoint(1, 0, amount);
    const diagonal = mapConformalSquareDiskPoint(diagonalUnit, diagonalUnit, amount);
    expect(Math.hypot(diagonal.x, diagonal.y)).toBeGreaterThan(
      Math.hypot(cardinal.x, cardinal.y) * 1.3,
    );

    const mapped = mapConformalSquareDiskPoint(point.x, point.y, amount);
    const inverse = invertConformalSquareDiskPoint(mapped.x, mapped.y, amount, 100000);
    expect(inverse.iterations).toBe(CONFORMAL_MAX_INVERSE_ITERATIONS);
    expect(inverse.residual).toBeLessThan(1e-8);
    expect(inverse.x).toBeCloseTo(point.x, 8);
    expect(inverse.y).toBeCloseTo(point.y, 8);
    expect(resolveConformalMapAmount(0.9, 0)).toBeCloseTo(0.45, 12);
    expect(resolveConformalMapAmount(0.9, Math.PI)).toBeCloseTo(0.9, 12);
    expect(resolveConformalMapAmount(0.9, -Math.PI)).toBeCloseTo(0, 12);
    expect(resolveConformalMapAmount(0.9, CARRIER_LIMIT)).toBeCloseTo(0.45, 12);
    expect(resolveConformalMapAmount(0.9, -CARRIER_LIMIT)).toBeCloseTo(0.45, 12);
  });

  it('is structurally distinct from both named comparators for every concept', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [cliffordTorusProjection, [cliffordAttractor, lissajousWeave]],
      [quaternionJuliaSlice, [boxFractal, contourBandScroll]],
      [mobiusRibbonConveyor, [rotatingTrefoilKnot, ribbonBands]],
      [conformalSquareDiskFlow, [radialPolarGrid, hyperbolicDiskLattice]],
    ];
    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, DEFAULTS[original.name], 60, 48, 307));
      for (const comparator of comparators) {
        expect(originalDigest, `${original.name} must not collapse to ${comparator.name}`).not.toBe(
          digest(render(comparator, undefined, 60, 48, 307)),
        );
      }
    }
  });
});
