import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hashString,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

type Rgb = [number, number, number];

interface DomainSample {
  readonly nearestDistanceSquared: number;
  readonly secondDistanceSquared: number;
  readonly localX: number;
  readonly localY: number;
  readonly variant: number;
}

const PATTERN_NAME = 'magnetic-domain-wall-creep';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = 6.2832;
const CARRIER_WARP = 1.55;
const DEFAULT_FIELD_BIAS = 0.6;
const UINT32_RANGE = 0x1_0000_0000;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'domainScale',
    label: 'Domain Scale',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'wallRoughness',
    label: 'Wall Roughness',
    min: 0,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'fieldBias',
    label: 'Oscillating Field Bias',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'fieldPhase',
    label: 'Field Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Domain Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  fieldPhase: {
    paramKey: 'fieldPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [Math.PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/** Maps the signed carrier to a seam-safe field without offset-center mirrors. */
export function resolveMagneticField(fieldPhase: number): number {
  const carrierAngle = TWO_PI * positiveFraction(fieldPhase / (2 * CARRIER_LIMIT));
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return Math.sin(warpedAngle);
}

/** Retains the default response while keeping low-bias frozen states legible. */
export function resolveMagneticDrive(fieldBias: number, fieldPhase: number): number {
  const lowBiasGain = 1 + Math.max(0, DEFAULT_FIELD_BIAS - fieldBias);
  return fieldBias * lowBiasGain * resolveMagneticField(fieldPhase);
}

/**
 * Derives the fixed domain mosaic and wall pinning phases from shared layout
 * controls. Field drive, carrier phase, and oversample density stay excluded.
 */
export function resolveMagneticLayoutSalt(options: PatternOptions): number {
  const structuralKey = [
    f(getParam(options, paramDefs, 'domainScale')),
    f(getParam(options, paramDefs, 'wallRoughness')),
  ].join(':');
  return f(
    hashString(`${PATTERN_NAME}:domains:${structuralKey}`) / UINT32_RANGE,
  );
}

function hash01(x: number, y: number, seed: number, salt: number): number {
  const offset = f(seed + f(salt));
  return hash21(f(f(x) + offset), f(f(y) - offset));
}

function sampleDomain(qx: number, qy: number, seed: number): DomainSample {
  const baseX = Math.floor(qx);
  const baseY = Math.floor(qy);
  let nearestDistanceSquared = Number.POSITIVE_INFINITY;
  let secondDistanceSquared = Number.POSITIVE_INFINITY;
  let localX = 0;
  let localY = 0;
  let variant = 0;

  // A fixed 3x3 Worley neighborhood creates irregular, seed-stable domains.
  // fieldPhase is deliberately absent: cells never flicker or re-seed.
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cellX = baseX + ox;
      const cellY = baseY + oy;
      const featureX = cellX + 0.18 + hash01(cellX, cellY, seed, 1) * 0.64;
      const featureY = cellY + 0.18 + hash01(cellX, cellY, seed, 2) * 0.64;
      const dx = qx - featureX;
      const dy = qy - featureY;
      const distanceSquared = dx * dx + dy * dy;

      if (distanceSquared < nearestDistanceSquared) {
        secondDistanceSquared = nearestDistanceSquared;
        nearestDistanceSquared = distanceSquared;
        localX = dx;
        localY = dy;
        variant = Math.min(2, Math.floor(hash01(cellX, cellY, seed, 3) * 3));
      } else if (distanceSquared < secondDistanceSquared) {
        secondDistanceSquared = distanceSquared;
      }
    }
  }

  return {
    nearestDistanceSquared,
    secondDistanceSquared,
    localX,
    localY,
    variant,
  };
}

function wallPosition(
  y: number,
  seed: number,
  wallRoughness: number,
  fieldDrive: number,
): number {
  // A single-valued x(y) graph guarantees one connected wall from top to
  // bottom. Three incommensurate seeded modes supply roughness without noise.
  const rough = wallRoughness * (
    0.075 * Math.sin(TWO_PI * (y * 1.35 + seed * 0.61))
      + 0.034 * Math.sin(TWO_PI * (y * 3.7 + seed * 1.17))
      + 0.015 * Math.sin(TWO_PI * (y * 8.1 + seed * 2.03))
  );
  const pinningResponse = 0.115
    + 0.035 * Math.sin(TWO_PI * (y * 2.15 + seed * 0.83));
  return rough + fieldDrive * pinningResponse;
}

/**
 * Magnetic Domain Wall Creep — a connected, pinned wall separates two
 * magnetization directions across a fixed irregular domain mosaic. The host
 * field moves only that wall; cells flip orientation as it passes them instead
 * of blinking independently or advancing as a checkerboard wipe.
 */
// scheme-mode: indexed — polarity families, domain seams, arrows, and wall use fixed slots
export const magneticDomainWallCreep: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Magnetic Domain Wall Creep',
  description:
    'A seeded irregular magnetic-domain mosaic flips coherently behind one connected jagged wall as a host-resolved oscillating field pushes against fixed pinning structure.',
  paramDefs,
  defaultModulations,
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./magnetic-domain-wall-creep.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      return {
        u_domainScale: getParam(options, paramDefs, 'domainScale')
          * getParam(options, paramDefs, 'granularity') / oversampleScale,
        u_wallRoughness: getParam(options, paramDefs, 'wallRoughness'),
        u_fieldBias: getParam(options, paramDefs, 'fieldBias'),
        u_fieldPhase: getParam(options, paramDefs, 'fieldPhase'),
        u_seedSalt: resolveMagneticLayoutSalt(options),
        u_oversampleScale: oversampleScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const domainScale = getParam(options, paramDefs, 'domainScale')
      * getParam(options, paramDefs, 'granularity') / oversampleScale;
    const wallRoughness = getParam(options, paramDefs, 'wallRoughness');
    const fieldBias = getParam(options, paramDefs, 'fieldBias');
    const fieldPhase = getParam(options, paramDefs, 'fieldPhase');
    const fieldDrive = resolveMagneticDrive(fieldBias, fieldPhase);
    const seed = resolveMagneticLayoutSalt(options);
    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const py = (y + 0.5 - centerY) / minDim;
      const wallX = wallPosition(py, seed, wallRoughness, fieldDrive);
      for (let x = 0; x < width; x++) {
        const px = (x + 0.5 - centerX) / minDim;
        const domain = sampleDomain(px * domainScale, py * domainScale, seed);
        const leftOfWall = px < wallX;
        const direction = leftOfWall ? 1 : -1;
        let bucket = leftOfWall ? 4 + domain.variant : 1 + domain.variant;

        // The distance gap between the closest two fixed sites is a stable
        // domain seam. It cannot flicker because phase never reaches the hash.
        const onDomainBoundary = domain.secondDistanceSquared
          - domain.nearestDistanceSquared < 0.052;
        if (onDomainBoundary) bucket = 0;

        // Small in-domain arrows make the two magnetization directions
        // explicit. Crossing the wall reverses the same fixed cell's arrow.
        const orientedX = domain.localX * direction;
        const shaft = Math.abs(domain.localY) < 0.026
          && orientedX > -0.22
          && orientedX < 0.18;
        const arrowHead = orientedX > 0.08
          && orientedX < 0.28
          && Math.abs(
            Math.abs(domain.localY) - (0.28 - orientedX) * 0.58,
          ) < 0.028;
        if (shaft || arrowHead) bucket = 0;

        // This final override is the only phase-moving topological boundary:
        // one bright, connected, rough wall rather than a column or cell wipe.
        if (Math.abs(px - wallX) < 0.013 + wallRoughness * 0.0025) bucket = 7;

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
