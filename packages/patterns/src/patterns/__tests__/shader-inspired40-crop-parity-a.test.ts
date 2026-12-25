import { createCanvas } from 'canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { anodizedInterferenceBands } from '../anodized-interference-bands.js';
import { capillarySoakFront } from '../capillary-soak-front.js';
import { chromaticPenumbraLattice } from '../chromatic-penumbra-lattice.js';
import { electrostaticEquipotentialDrift } from '../electrostatic-equipotential-drift.js';
import { hallEffectCurrentMap } from '../hall-effect-current-map.js';
import { interferometerFringeShear } from '../interferometer-fringe-shear.js';
import { kelvinHelmholtzBillowTrain } from '../kelvin-helmholtz-billow-train.js';
import { lagrangianDyeFold } from '../lagrangian-dye-fold.js';
import { magneticDomainWallCreep } from '../magnetic-domain-wall-creep.js';
import { polarizationEllipseTiles } from '../polarization-ellipse-tiles.js';
import { seaSurfaceSunglint } from '../sea-surface-sunglint.js';
import { taylorCouetteVortexSection } from '../taylor-couette-vortex-section.js';
import { thermalPrinterGhostRoll } from '../thermal-printer-ghost-roll.js';

afterEach(async () => {
  // Yield a macrotask between synchronous cases so Vitest's worker RPC can read its onTaskUpdate ack (60 s birpc timeout in Vitest 3.x).
  await new Promise<void>((resolve) => setImmediate(resolve));
});

const DIRECT_SIZE = 400;
const OVERSAMPLE_SCALE = 3;
const OVERSAMPLED_SIZE = DIRECT_SIZE * OVERSAMPLE_SCALE;
const GRANULARITIES = [0.2, 1, 2, 5] as const;
const SEED = 0x4987;

const FROZEN_NONDEFAULTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'anodized-interference-bands': {
    bandScale: 10,
    warpStrength: 0.7,
    brushDensity: 1.1,
    oxideOffset: 0.25,
  },
  'chromatic-penumbra-lattice': {
    occluderScale: 0.55,
    shadowOffset: 0.24,
    softness: 0.35,
    latticeSkew: -0.2,
  },
  'sea-surface-sunglint': {
    waveScale: 11.75,
    crossWave: 0.45,
    glintThreshold: 0.74,
    wavePhase: 1.5708,
  },
  'taylor-couette-vortex-section': {
    bandCount: 19,
    vortexAspect: 0.75,
    wallGap: 0.23,
    sectionSkew: -0.2,
  },
  'kelvin-helmholtz-billow-train': {
    billowScale: 9.5,
    shearStrength: 0.65,
    curlTightness: 0.5,
    flowPhase: 1.5708146928,
  },
  'lagrangian-dye-fold': {
    stripeDensity: 42,
    foldStrength: 0.35,
    foldCount: 3,
    foldPhase: 1.5708146928,
  },
  'hall-effect-current-map': {
    contactCount: 9,
    fieldStrength: 0.7,
    streamlineCount: 32,
    hallBias: -0.5,
  },
  'polarization-ellipse-tiles': {
    tileScale: 15,
    eccentricityRange: 0.25,
    angleTwist: 0.6,
    strokeWidth: 3.1,
  },
  'electrostatic-equipotential-drift': {
    chargeCount: 4,
    contourLevels: 20,
    chargeOrbit: 0.25,
    orbitPhase: 1.5708146928,
  },
  'magnetic-domain-wall-creep': {
    domainScale: 19,
    wallRoughness: 0.35,
    fieldBias: 0.25,
    fieldPhase: 1.5708,
  },
  'interferometer-fringe-shear': {
    fringeSpacing: 26,
    inclusionCount: 8,
    shearStrength: 0.4,
    forkWidth: 0.35,
  },
  'capillary-soak-front': {
    fiberScale: 11.5,
    wickBranching: 0.3,
    rimWidth: 0.23,
    soakPhase: 1.5708146928,
  },
  'thermal-printer-ghost-roll': {
    feedSpacing: 16,
    dropoutRate: 0.3,
    ghostOffset: 29,
    heatSpread: 0.4,
  },
};

// Exact audit/catalog nondefaults are used for every structural and motion
// control. Granularity is deliberately supplied by the focused matrix below.
const PARAM_STATES = ['default', 'frozen-nondefault'] as const;
type ParamState = typeof PARAM_STATES[number];

const COLOR_SCHEME: ColorScheme = {
  id: 'crop-parity-a',
  name: 'crop-parity-a',
  palette: [
    '#07111f',
    '#f94144',
    '#f3722c',
    '#f9c74f',
    '#90be6d',
    '#43aa8b',
    '#577590',
    '#c77dff',
  ],
};

const CPU_PATTERNS = [
  anodizedInterferenceBands,
  chromaticPenumbraLattice,
  seaSurfaceSunglint,
  taylorCouetteVortexSection,
  kelvinHelmholtzBillowTrain,
  lagrangianDyeFold,
  hallEffectCurrentMap,
  polarizationEllipseTiles,
  electrostaticEquipotentialDrift,
  magneticDomainWallCreep,
  interferometerFringeShear,
  capillarySoakFront,
  thermalPrinterGhostRoll,
] as const;

const VECTOR_PATTERNS = new Set<PatternGenerator>([
  chromaticPenumbraLattice,
  polarizationEllipseTiles,
]);

interface CropDifference {
  readonly differentPixels: number;
  readonly differentTopologyPixels: number;
  readonly largestChannelDelta: number;
  readonly firstDifferentPixel: { x: number; y: number } | null;
}

function frozenParams(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
): Record<string, number> {
  const defaults = Object.fromEntries((pattern.paramDefs ?? []).map((def) => [
    def.key,
    def.key === 'granularity' ? granularity : def.defaultValue,
  ]));
  if (state === 'default') return defaults;
  return {
    ...defaults,
    ...FROZEN_NONDEFAULTS[pattern.name],
    granularity,
  };
}

function renderOptions(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  state: ParamState,
): PatternOptions {
  return {
    width: size,
    height: size,
    rand: createRandom(SEED),
    colorScheme: COLOR_SCHEME,
    params: frozenParams(pattern, granularity, state),
  };
}

function renderDirect(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
): Uint8ClampedArray {
  const canvas = createCanvas(DIRECT_SIZE, DIRECT_SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, renderOptions(pattern, DIRECT_SIZE, granularity, state));
  return ctx.getImageData(0, 0, DIRECT_SIZE, DIRECT_SIZE).data as unknown as Uint8ClampedArray;
}

function renderOversampledCrop(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
): Uint8ClampedArray {
  const canvas = createCanvas(OVERSAMPLED_SIZE, OVERSAMPLED_SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const options = withOversampleCompensation(
    renderOptions(pattern, OVERSAMPLED_SIZE, granularity, state),
    pattern.paramDefs ?? [],
    pattern.name,
    OVERSAMPLE_SCALE,
  );
  pattern.generate(ctx, options);
  const cropOffset = (OVERSAMPLED_SIZE - DIRECT_SIZE) / 2;
  return ctx.getImageData(cropOffset, cropOffset, DIRECT_SIZE, DIRECT_SIZE).data as unknown as Uint8ClampedArray;
}

function compareCrops(
  direct: Uint8ClampedArray,
  oversampled: Uint8ClampedArray,
): CropDifference {
  let differentPixels = 0;
  let differentTopologyPixels = 0;
  let largestChannelDelta = 0;
  let firstDifferentPixel: CropDifference['firstDifferentPixel'] = null;

  for (let index = 0; index < direct.length; index += 4) {
    let different = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(direct[index + channel] - oversampled[index + channel]);
      largestChannelDelta = Math.max(largestChannelDelta, delta);
      different ||= delta !== 0;
    }
    if (!different) continue;
    differentPixels++;
    if (firstDifferentPixel == null) {
      const pixel = index / 4;
      firstDifferentPixel = {
        x: pixel % DIRECT_SIZE,
        y: Math.floor(pixel / DIRECT_SIZE),
      };
    }

    const directStrength = Math.max(
      Math.abs(direct[index] - 7),
      Math.abs(direct[index + 1] - 17),
      Math.abs(direct[index + 2] - 31),
    );
    const oversampledStrength = Math.max(
      Math.abs(oversampled[index] - 7),
      Math.abs(oversampled[index + 1] - 17),
      Math.abs(oversampled[index + 2] - 31),
    );
    if ((directStrength >= 24) !== (oversampledStrength >= 24)) {
      differentTopologyPixels++;
    }
  }

  return {
    differentPixels,
    differentTopologyPixels,
    largestChannelDelta,
    firstDifferentPixel,
  };
}

describe.each(CPU_PATTERNS)('$name centered-crop covariance (#4987)', (pattern) => {
  it.each(PARAM_STATES.flatMap((state) => (
    GRANULARITIES.map((granularity) => ({ state, granularity }))
  )))('preserves $state logical topology at granularity $granularity', ({ state, granularity }) => {
    const direct = renderDirect(pattern, granularity, state);
    const oversampled = renderOversampledCrop(pattern, granularity, state);
    const difference = compareCrops(direct, oversampled);

    if (!VECTOR_PATTERNS.has(pattern)) {
      // Pixel-field generators have no rasterizer ambiguity: pin the complete
      // crop, including seeded hash cells, connected walls/fronts, and buckets.
      expect(difference).toEqual({
        differentPixels: 0,
        differentTopologyPixels: 0,
        largestChannelDelta: 0,
        firstDifferentPixel: null,
      });
      return;
    }

    // Cairo's device-surface origin can move a few antialiased edge samples by
    // one coverage quantum even under an integer CTM translation. The ordered
    // logical landmarks/styles are pinned separately below; this mask permits
    // only that narrow raster edge, never a shifted or re-identified motif.
    const limit = pattern === chromaticPenumbraLattice
      ? { pixels: 24, topology: 0, channel: 2 }
      : { pixels: 200, topology: 6, channel: 12 };
    expect(difference.differentPixels).toBeLessThanOrEqual(limit.pixels);
    expect(difference.differentTopologyPixels).toBeLessThanOrEqual(limit.topology);
    expect(difference.largestChannelDelta).toBeLessThanOrEqual(limit.channel);
  }, 60_000);
});

interface GeometryCall {
  readonly kind: 'arc' | 'ellipse' | 'gradient';
  readonly values: readonly number[];
  readonly style: string;
}

function captureVectorGeometry(
  pattern: typeof chromaticPenumbraLattice | typeof polarizationEllipseTiles,
  size: number,
  granularity: number,
  state: ParamState,
  oversampled: boolean,
): GeometryCall[] {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const calls: GeometryCall[] = [];

  // Both vector generators put O in the canvas CTM and keep their path inputs
  // logical. These intercepted method arguments therefore need no `- O`
  // normalization: a 1200 render intentionally records the same raw landmark
  // coordinates as its direct 400 counterpart.

  const originalArc = ctx.arc.bind(ctx);
  ctx.arc = ((
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void => {
    calls.push({
      kind: 'arc',
      values: [x, y, radius, startAngle, endAngle, counterclockwise ? 1 : 0],
      style: '',
    });
    originalArc(x, y, radius, startAngle, endAngle, counterclockwise);
  }) as typeof ctx.arc;

  const originalEllipse = ctx.ellipse.bind(ctx);
  ctx.ellipse = ((
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void => {
    calls.push({
      kind: 'ellipse',
      values: [
        x,
        y,
        radiusX,
        radiusY,
        rotation,
        startAngle,
        endAngle,
        counterclockwise ? 1 : 0,
        ctx.lineWidth,
      ],
      style: String(ctx.strokeStyle),
    });
    originalEllipse(
      x,
      y,
      radiusX,
      radiusY,
      rotation,
      startAngle,
      endAngle,
      counterclockwise,
    );
  }) as typeof ctx.ellipse;

  const originalCreateRadialGradient = ctx.createRadialGradient.bind(ctx);
  ctx.createRadialGradient = ((
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient => {
    calls.push({
      kind: 'gradient',
      values: [x0, y0, r0, x1, y1, r1],
      style: '',
    });
    return originalCreateRadialGradient(x0, y0, r0, x1, y1, r1);
  }) as typeof ctx.createRadialGradient;

  const baseOptions = renderOptions(pattern, size, granularity, state);
  const options = oversampled
    ? withOversampleCompensation(
        baseOptions,
        pattern.paramDefs ?? [],
        pattern.name,
        OVERSAMPLE_SCALE,
      )
    : baseOptions;
  pattern.generate(ctx as unknown as CanvasRenderingContext2D, options);

  // Compensation arithmetic can differ by one final binary rounding bit
  // (for example 0.2 * 3 / 3). A ceil-based generator may consequently visit
  // one additional row wholly beyond the crop even though all visible pixels
  // and landmarks are identical. Compare the exact ordered geometry whose
  // bounds can affect the logical viewport, excluding only unreachable work.
  const logicalSize = oversampled ? size / OVERSAMPLE_SCALE : size;
  return calls.filter(({ kind, values }) => {
    const [x, y] = kind === 'gradient'
      ? [values[3], values[4]]
      : [values[0], values[1]];
    const radius = kind === 'ellipse'
      ? Math.max(values[2], values[3])
      : kind === 'gradient'
        ? values[5]
        : values[2];
    return x + radius >= 0
      && x - radius <= logicalSize
      && y + radius >= 0
      && y - radius <= logicalSize;
  });
}

describe.each([
  chromaticPenumbraLattice,
  polarizationEllipseTiles,
] as const)('$name logical landmark covariance (#4987)', (pattern) => {
  it.each(PARAM_STATES.flatMap((state) => (
    GRANULARITIES.map((granularity) => ({ state, granularity }))
  )))('keeps $state ordered IDs, styles, and landmarks at g=$granularity', ({
    state,
    granularity,
  }) => {
    const direct = captureVectorGeometry(pattern, DIRECT_SIZE, granularity, state, false);
    const oversampled = captureVectorGeometry(
      pattern,
      OVERSAMPLED_SIZE,
      granularity,
      state,
      true,
    );

    expect(oversampled).toHaveLength(direct.length);
    let largestCoordinateDelta = 0;
    let identityMismatches = 0;
    for (let index = 0; index < direct.length; index++) {
      const expected = direct[index];
      const actual = oversampled[index];
      if (actual.kind !== expected.kind || actual.style !== expected.style) {
        identityMismatches++;
      }
      expect(actual.values).toHaveLength(expected.values.length);
      for (let valueIndex = 0; valueIndex < expected.values.length; valueIndex++) {
        largestCoordinateDelta = Math.max(
          largestCoordinateDelta,
          Math.abs(actual.values[valueIndex] - expected.values[valueIndex]),
        );
      }
    }

    expect(identityMismatches).toBe(0);
    expect(largestCoordinateDelta).toBeLessThan(1e-10);
  });
});

const LOGICAL_GPU_UNIFORMS = [
  {
    pattern: seaSurfaceSunglint,
    keys: ['u_waveFrequency', 'u_wavePhase'],
    phase: { param: 'wavePhase', uniform: 'u_wavePhase' },
  },
  {
    pattern: kelvinHelmholtzBillowTrain,
    keys: ['u_billowScale', 'u_flowPhase'],
    phase: { param: 'flowPhase', uniform: 'u_flowPhase' },
  },
  {
    pattern: lagrangianDyeFold,
    keys: ['u_stripeDensity', 'u_foldPhase'],
    phase: { param: 'foldPhase', uniform: 'u_foldPhase' },
  },
  {
    pattern: magneticDomainWallCreep,
    keys: ['u_domainScale', 'u_fieldPhase'],
    phase: { param: 'fieldPhase', uniform: 'u_fieldPhase' },
  },
  {
    pattern: capillarySoakFront,
    keys: ['u_fiberScale', 'u_granularity', 'u_soakPhase'],
    phase: { param: 'soakPhase', uniform: 'u_soakPhase' },
  },
] as const;

describe('Batch A GPU logical viewport uniforms (#4987)', () => {
  it.each(LOGICAL_GPU_UNIFORMS)(
    '$pattern.name keeps both frozen-state logical uniforms invariant across the 3x backing canvas',
    ({ pattern, keys, phase }) => {
      for (const state of PARAM_STATES) {
        for (const granularity of GRANULARITIES) {
          const directOptions = renderOptions(pattern, DIRECT_SIZE, granularity, state);
          const oversampledOptions = withOversampleCompensation(
            renderOptions(pattern, OVERSAMPLED_SIZE, granularity, state),
            pattern.paramDefs ?? [],
            pattern.name,
            OVERSAMPLE_SCALE,
          );
          const direct = pattern.gpu!.buildUniforms!(directOptions);
          const oversampled = pattern.gpu!.buildUniforms!(oversampledOptions);

          expect(direct.u_oversampleScale).toBe(1);
          expect(oversampled.u_oversampleScale).toBe(OVERSAMPLE_SCALE);
          for (const key of keys) {
            expect(oversampled[key], `${pattern.name} ${state} ${key} at g=${granularity}`)
              .toBeCloseTo(direct[key] as number, 12);
          }
          expect(direct[phase.uniform], `${pattern.name} ${state} phase at g=${granularity}`)
            .toBeCloseTo(frozenParams(pattern, granularity, state)[phase.param], 12);
        }
      }
    },
  );

  it('keeps electrostatic primary scaling compensated while guide styling stays logical', () => {
    for (const state of PARAM_STATES) {
      for (const granularity of GRANULARITIES) {
        const directOptions = renderOptions(
          electrostaticEquipotentialDrift,
          DIRECT_SIZE,
          granularity,
          state,
        );
        const oversampledOptions = withOversampleCompensation(
          renderOptions(
            electrostaticEquipotentialDrift,
            OVERSAMPLED_SIZE,
            granularity,
            state,
          ),
          electrostaticEquipotentialDrift.paramDefs ?? [],
          electrostaticEquipotentialDrift.name,
          OVERSAMPLE_SCALE,
        );
        const direct = electrostaticEquipotentialDrift.gpu!.buildUniforms!(directOptions);
        const oversampled = electrostaticEquipotentialDrift.gpu!.buildUniforms!(
          oversampledOptions,
        );

        expect((oversampled.u_domainScale as number) / OVERSAMPLE_SCALE)
          .toBeCloseTo(direct.u_domainScale as number, 12);
        expect(oversampled.u_guideGranularity)
          .toBeCloseTo(direct.u_guideGranularity as number, 12);
        expect(oversampled.u_logicalMinDimension).toBe(direct.u_logicalMinDimension);
        expect(oversampled.u_orbitPhase, `${state} orbit phase at g=${granularity}`)
          .toBeCloseTo(direct.u_orbitPhase as number, 12);
        expect(direct.u_orbitPhase, `${state} direct orbit phase at g=${granularity}`)
          .toBeCloseTo(
            frozenParams(
              electrostaticEquipotentialDrift,
              granularity,
              state,
            ).orbitPhase,
            12,
          );
      }
    }
  });

  it.each(LOGICAL_GPU_UNIFORMS)(
    '$pattern.name consumes the scale in a centered logical fragment viewport',
    async ({ pattern }) => {
      const source = await pattern.gpu!.loadFragSource();
      expect(source).toContain('u_resolution / max(1.0, u_oversampleScale)');
      expect(source).toContain('(u_resolution - logicalResolution) * 0.5');
      expect(source).toContain('logicalFragCoord');
    },
  );

  it('keeps electrostatic primary coordinates compensated and guide controls logical', async () => {
    const source = await electrostaticEquipotentialDrift.gpu!.loadFragSource();
    expect(source).toContain('domainMinDim = minDim / u_domainScale');
    expect(source).toContain('u_logicalMinDimension / u_guideGranularity');
    expect(source).toContain('u_guideGranularity * u_guideGranularity');
  });
});
