import { createCanvas } from 'canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { acousticLevitationNodeDrift } from '../acoustic-levitation-node-drift.js';
import { acousticMetamaterialCells } from '../acoustic-metamaterial-cells.js';
import { cliffordTorusProjection } from '../clifford-torus-projection.js';
import { codecMotionVectorBlocks } from '../codec-motion-vector-blocks.js';
import { conformalSquareDiskFlow } from '../conformal-square-disk-flow.js';
import { ctenophoreCombPulse } from '../ctenophore-comb-pulse.js';
import { eInkRefreshFront } from '../e-ink-refresh-front.js';
import { mobiusRibbonConveyor } from '../mobius-ribbon-conveyor.js';
import { photonicCrystalDefectWaveguide } from '../photonic-crystal-defect-waveguide.js';
import { radiolarianSilicaAtlas } from '../radiolarian-silica-atlas.js';
import { siphonophoreBellChain } from '../siphonophore-bell-chain.js';
import { stereographicCircleNet } from '../stereographic-circle-net.js';
import { zipperColorExchange } from '../zipper-color-exchange.js';

afterEach(async () => {
  // Yield a macrotask between synchronous cases so Vitest's worker RPC can read its onTaskUpdate ack (60 s birpc timeout in Vitest 3.x).
  await new Promise<void>((resolve) => setImmediate(resolve));
});

const DIRECT_SIZE = 400;
const BACKING_SIZE = 1200;
const OVERSAMPLE_SCALE = BACKING_SIZE / DIRECT_SIZE;
const GRANULARITIES = [0.2, 1, 2, 5] as const;
const SEED = 4987;

const FROZEN_NONDEFAULTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'e-ink-refresh-front': {
    dotPitch: 13,
    ghostAmount: 0.5,
    frontRoughness: 0.25,
    refreshPhase: 1.5708,
    granularity: 1.45,
  },
  'codec-motion-vector-blocks': {
    blockScale: 20,
    vectorDensity: 0.75,
    displacement: 0.35,
    residueStrength: 0.25,
    granularity: 1.45,
  },
  'stereographic-circle-net': {
    circleDensity: 23,
    poleOffset: -0.35,
    projectionStrength: 0.4,
    lineWidth: 3.1,
    granularity: 1.45,
  },
  'zipper-color-exchange': {
    toothScale: 24,
    seamWidth: 0.31,
    closureSharpness: 0.35,
    zipPhase: 1.5708,
    granularity: 1.45,
  },
  'clifford-torus-projection': {
    sampleDensity: 288,
    tubeRadius: 0.047,
    projectionAngle: 68,
    phaseColor: 0.25,
    granularity: 1.45,
  },
  'mobius-ribbon-conveyor': {
    ribbonWidth: 0.47,
    twistDepth: 0.45,
    perspective: 0.3,
    conveyorPhase: 1.5708146928,
    granularity: 1.45,
  },
  'conformal-square-disk-flow': {
    gridDensity: 29,
    mappingStrength: 0.25,
    lineWidth: 2.7,
    mapPhase: 1.5708146928,
    granularity: 1.45,
  },
  'radiolarian-silica-atlas': {
    specimenCount: 14,
    poreSides: 6,
    spineDensity: 23,
    shellLayers: 2,
    granularity: 1.45,
  },
  'siphonophore-bell-chain': {
    chainCount: 7,
    bellSpacing: 1,
    bellTaper: 0.41,
    stemWidth: 0.13,
    granularity: 1.45,
  },
  'ctenophore-comb-pulse': {
    bodyCount: 10,
    combRows: 6,
    flashWidth: 0.22,
    pulsePhase: 1.5708,
    granularity: 1.45,
  },
  'acoustic-metamaterial-cells': {
    cellScale: 11,
    neckLength: 0.35,
    cavityTurns: 6,
    variation: 0.75,
    granularity: 1.45,
  },
  'photonic-crystal-defect-waveguide': {
    latticePitch: 23,
    guideWidth: 4,
    defectRadius: 2.4,
    edgeGlow: 0.25,
    granularity: 1.45,
  },
  'acoustic-levitation-node-drift': {
    nodeSpacing: 15,
    particleDensity: 0.35,
    trapStrength: 0.25,
    nodePhase: 1.5708,
    granularity: 1.45,
  },
};

const PARAM_STATES = ['defaults', 'frozen nondefaults'] as const;
type ParamState = typeof PARAM_STATES[number];

const TEST_SCHEME: ColorScheme = {
  id: 'shader-inspired40-crop-parity-b',
  name: 'Shader Inspired 40 Crop Parity B',
  palette: [
    '#101724',
    '#e9e5d5',
    '#52b7d9',
    '#e29145',
    '#7bd49b',
    '#b782dc',
    '#eb6175',
    '#f2cd58',
  ],
};

const PATTERNS = [
  eInkRefreshFront,
  codecMotionVectorBlocks,
  stereographicCircleNet,
  zipperColorExchange,
  cliffordTorusProjection,
  mobiusRibbonConveyor,
  conformalSquareDiskFlow,
  radiolarianSilicaAtlas,
  siphonophoreBellChain,
  ctenophoreCombPulse,
  acousticMetamaterialCells,
  photonicCrystalDefectWaveguide,
  acousticLevitationNodeDrift,
] as const;

const GPU_PATTERNS = [
  eInkRefreshFront,
  zipperColorExchange,
  mobiusRibbonConveyor,
  conformalSquareDiskFlow,
  ctenophoreCombPulse,
  acousticLevitationNodeDrift,
] as const;

// Cairo may quantize an integer-translated vector edge a few coverage units
// differently even when the submitted paths are covariant. These three are
// therefore gated both by a tight full-image raster allowance and by the exact
// command/topology comparison below. Every pixel-written generator remains
// byte-exact.
const VECTOR_RASTER_TOLERANCE: Readonly<Record<string, PixelTolerance>> = {
  'clifford-torus-projection': { maxPixels: 64, maxChannelDelta: 8 },
  'photonic-crystal-defect-waveguide': { maxPixels: 64, maxChannelDelta: 8 },
  'acoustic-levitation-node-drift': { maxPixels: 64, maxChannelDelta: 8 },
};

const FROZEN_VECTOR_RASTER_TOLERANCE: Readonly<Record<string, PixelTolerance>> = {
  // The frozen low-density/trap state exposes more translated circle edges,
  // while the exact command/topology assertion below still pins every path.
  'acoustic-levitation-node-drift': { maxPixels: 160, maxChannelDelta: 8 },
};

const VECTOR_TOPOLOGY_PATTERNS = [
  cliffordTorusProjection,
  photonicCrystalDefectWaveguide,
  acousticLevitationNodeDrift,
] as const;

interface PixelTolerance {
  readonly maxPixels: number;
  readonly maxChannelDelta: number;
}

interface TraceEntry {
  readonly kind: 'call' | 'set';
  readonly name: string;
  readonly values: readonly unknown[];
}

function renderParams(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
): Record<string, number> {
  const params = state === 'defaults'
    ? Object.fromEntries(
      (pattern.paramDefs ?? []).map((definition) => [definition.key, definition.defaultValue]),
    )
    : FROZEN_NONDEFAULTS[pattern.name];
  return {
    ...params,
    granularity,
  };
}

function renderOptions(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  state: ParamState,
): PatternOptions {
  const options: PatternOptions = {
    width: size,
    height: size,
    rand: createRandom(SEED),
    colorScheme: TEST_SCHEME,
    params: renderParams(pattern, granularity, state),
  };
  return size === BACKING_SIZE
    ? withOversampleCompensation(
      options,
      pattern.paramDefs ?? [],
      pattern.name,
      OVERSAMPLE_SCALE,
    )
    : options;
}

function renderCrop(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  state: ParamState,
): Uint8ClampedArray {
  const canvas = createCanvas(size, size);
  const context = canvas.getContext('2d');
  try {
    pattern.generate(
      context as unknown as CanvasRenderingContext2D,
      renderOptions(pattern, size, granularity, state),
    );
    const offset = (size - DIRECT_SIZE) / 2;
    return context.getImageData(offset, offset, DIRECT_SIZE, DIRECT_SIZE).data;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function renderTrace(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  state: ParamState,
): TraceEntry[] {
  const entries: TraceEntry[] = [];
  const properties = new Map<PropertyKey, unknown>();
  const context = new Proxy<Record<PropertyKey, unknown>>({}, {
    get(_target, property): unknown {
      if (properties.has(property)) return properties.get(property);
      return (...values: unknown[]): void => {
        entries.push({ kind: 'call', name: String(property), values });
      };
    },
    set(_target, property, value): boolean {
      properties.set(property, value);
      entries.push({ kind: 'set', name: String(property), values: [value] });
      return true;
    },
  });
  pattern.generate(
    context as unknown as CanvasRenderingContext2D,
    renderOptions(pattern, size, granularity, state),
  );
  return entries;
}

function normalizeTrace(entries: readonly TraceEntry[], size: number): TraceEntry[] {
  const offset = (size - DIRECT_SIZE) * 0.5;
  let omittedBackground = false;
  return entries.flatMap((entry): TraceEntry[] => {
    if (
      !omittedBackground
      && entry.kind === 'call'
      && entry.name === 'fillRect'
      && entry.values[0] === 0
      && entry.values[1] === 0
      && entry.values[2] === size
      && entry.values[3] === size
    ) {
      omittedBackground = true;
      return [];
    }

    if (entry.kind !== 'call') return [entry];
    const values = [...entry.values];
    if (
      entry.name === 'moveTo'
      || entry.name === 'lineTo'
      || entry.name === 'arc'
      || entry.name === 'fillRect'
      || entry.name === 'strokeRect'
    ) {
      values[0] = (values[0] as number) - offset;
      values[1] = (values[1] as number) - offset;
    }
    return [{ ...entry, values }];
  });
}

function expectTraceClose(
  direct: readonly TraceEntry[],
  crop: readonly TraceEntry[],
  label: string,
): void {
  expect(crop, `${label} command count`).toHaveLength(direct.length);
  direct.forEach((entry, entryIndex) => {
    const candidate = crop[entryIndex];
    expect(candidate.kind, `${label} command ${entryIndex} kind`).toBe(entry.kind);
    expect(candidate.name, `${label} command ${entryIndex} name`).toBe(entry.name);
    expect(candidate.values, `${label} command ${entryIndex} arity`).toHaveLength(entry.values.length);
    entry.values.forEach((value, valueIndex) => {
      const candidateValue = candidate.values[valueIndex];
      if (typeof value === 'number') {
        expect(
          candidateValue as number,
          `${label} command ${entryIndex} value ${valueIndex}`,
        ).toBeCloseTo(value, 10);
      } else {
        expect(candidateValue, `${label} command ${entryIndex} value ${valueIndex}`).toBe(value);
      }
    });
  });
}

interface PixelMismatch {
  readonly count: number;
  readonly first: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxChannelDelta: number;
}

function pixelMismatch(
  direct: Uint8ClampedArray,
  crop: Uint8ClampedArray,
): PixelMismatch {
  let count = 0;
  let first = -1;
  let minX = DIRECT_SIZE;
  let minY = DIRECT_SIZE;
  let maxX = -1;
  let maxY = -1;
  let maxChannelDelta = 0;
  for (let offset = 0; offset < direct.length; offset += 4) {
    if (
      direct[offset] !== crop[offset]
      || direct[offset + 1] !== crop[offset + 1]
      || direct[offset + 2] !== crop[offset + 2]
      || direct[offset + 3] !== crop[offset + 3]
    ) {
      const pixel = offset / 4;
      const x = pixel % DIRECT_SIZE;
      const y = Math.floor(pixel / DIRECT_SIZE);
      if (first < 0) first = pixel;
      count++;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (let channel = 0; channel < 4; channel++) {
        maxChannelDelta = Math.max(
          maxChannelDelta,
          Math.abs(direct[offset + channel] - crop[offset + channel]),
        );
      }
    }
  }
  return { count, first, minX, minY, maxX, maxY, maxChannelDelta };
}

function expectUniformClose(
  direct: number | number[],
  crop: number | number[],
  label: string,
): void {
  if (Array.isArray(direct)) {
    expect(Array.isArray(crop), label).toBe(true);
    expect(crop, label).toHaveLength(direct.length);
    direct.forEach((value, index) => {
      expect((crop as number[])[index], `${label}[${index}]`).toBeCloseTo(value, 10);
    });
    return;
  }
  expect(Array.isArray(crop), label).toBe(false);
  expect(crop as number, label).toBeCloseTo(direct, 10);
}

describe('Shader-Inspired 40 centered-crop covariance, Batch B (#4987)', () => {
  for (const pattern of PATTERNS) {
    it(`${pattern.name} preserves centered crop pixels in both frozen states`, () => {
      const failures: string[] = [];
      for (const state of PARAM_STATES) {
        for (const granularity of GRANULARITIES) {
          const direct = renderCrop(pattern, DIRECT_SIZE, granularity, state);
          const crop = renderCrop(pattern, BACKING_SIZE, granularity, state);
          const mismatch = pixelMismatch(direct, crop);
          const tolerance = (
            state === 'frozen nondefaults'
              ? FROZEN_VECTOR_RASTER_TOLERANCE[pattern.name]
              : undefined
          ) ?? VECTOR_RASTER_TOLERANCE[pattern.name] ?? {
            maxPixels: 0,
            maxChannelDelta: 0,
          };
          if (
            mismatch.count > tolerance.maxPixels
            || mismatch.maxChannelDelta > tolerance.maxChannelDelta
          ) {
            failures.push(
              `${state} g=${granularity}: ${mismatch.count} pixels, first=${mismatch.first % DIRECT_SIZE},${Math.floor(mismatch.first / DIRECT_SIZE)}, bounds=${mismatch.minX},${mismatch.minY}-${mismatch.maxX},${mismatch.maxY}, delta<=${mismatch.maxChannelDelta}`,
            );
          }
        }
      }
      expect(failures, `${pattern.name} crop mismatches`).toEqual([]);
    }, 180_000);
  }

  for (const pattern of VECTOR_TOPOLOGY_PATTERNS) {
    it.each(PARAM_STATES.flatMap((state) => (
      GRANULARITIES.map((granularity) => ({ state, granularity }))
    )))(`${pattern.name} submits the same translated path topology for $state at g=$granularity`, ({
      state,
      granularity,
    }) => {
      const direct = normalizeTrace(
        renderTrace(pattern, DIRECT_SIZE, granularity, state),
        DIRECT_SIZE,
      );
      const crop = normalizeTrace(
        renderTrace(pattern, BACKING_SIZE, granularity, state),
        BACKING_SIZE,
      );
      expectTraceClose(direct, crop, `${pattern.name} ${state} g=${granularity}`);
    });
  }

  it('keeps GPU topology uniforms in the same logical 400px viewport', () => {
    for (const pattern of GPU_PATTERNS) {
      const buildUniforms = pattern.gpu?.buildUniforms;
      expect(buildUniforms, `${pattern.name} uniform builder`).toBeTypeOf('function');
      for (const state of PARAM_STATES) {
        for (const granularity of GRANULARITIES) {
          const direct = buildUniforms!(
            renderOptions(pattern, DIRECT_SIZE, granularity, state),
          );
          const crop = buildUniforms!(
            renderOptions(pattern, BACKING_SIZE, granularity, state),
          );
          const logicalResolution = crop.u_logicalResolution;
          const logicalOffset = crop.u_logicalOffset;

          if (logicalResolution != null || logicalOffset != null) {
            expect(direct.u_logicalResolution, `${pattern.name} direct logical resolution`)
              .toEqual([DIRECT_SIZE, DIRECT_SIZE]);
            expect(logicalResolution, `${pattern.name} crop logical resolution`)
              .toEqual([DIRECT_SIZE, DIRECT_SIZE]);
            expect(direct.u_logicalOffset, `${pattern.name} direct logical offset`).toEqual([0, 0]);
            expect(logicalOffset, `${pattern.name} crop logical offset`).toEqual([400, 400]);
          }

          for (const [key, directValue] of Object.entries(direct)) {
            if (key === 'u_logicalOffset') continue;
            expect(crop, `${pattern.name} crop uniform ${key}`).toHaveProperty(key);
            expectUniformClose(
              directValue,
              crop[key],
              `${pattern.name} ${state} g=${granularity} ${key}`,
            );
          }
        }
      }
    }
  });
});
