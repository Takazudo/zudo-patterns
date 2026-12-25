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
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'zipper-color-exchange';
const CARRIER_LIMIT = 6.2832;
const TWO_PI = Math.PI * 2;
const PI = Math.PI;
const CARRIER_WARP = 1.55;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'toothScale',
    label: 'Tooth Scale',
    min: 7,
    max: 30,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'seamWidth',
    label: 'Open Seam Width',
    min: 0.04,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'closureSharpness',
    label: 'Closure Sharpness',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'zipPhase',
    label: 'Zip Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Tooth Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  zipPhase: {
    paramKey: 'zipPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [PI],
  },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

export interface ZipperSeamProfile {
  readonly openGapScale: number;
  readonly toothDepthScale: number;
  readonly edgeWidthScale: number;
}

/** Converts the descriptor's physical seam range into zipper-scale geometry. */
export function resolveZipperSeamProfile(seamWidth: number): ZipperSeamProfile {
  const normalized = clamp01((seamWidth - 0.04) / 0.36);
  return {
    openGapScale: 0.18 + normalized * 0.95,
    toothDepthScale: 0.7 + normalized * 0.25,
    edgeWidthScale: 0.055 + normalized * 0.07,
  };
}

/** Maps both signed carrier endpoints to the same exact turn position. */
export function zipperCarrierAngle(zipPhase: number): number {
  const turns = positiveModulo(zipPhase / (2 * CARRIER_LIMIT), 1);
  return turns * TWO_PI;
}

/**
 * Resolves the signed phase carrier to the zipper front's normalized travel.
 * The anchored warp is zero at the center, sine extrema, and signed seam, but
 * prevents a non-zero modulation center from landing on mirror-equal travel.
 */
export function resolveZipperTravel(zipPhase: number): number {
  const carrierAngle = zipperCarrierAngle(zipPhase);
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return 0.5 + Math.sin(warpedAngle) * 0.5;
}

export type ZipperRegion =
  | 'background'
  | 'upper'
  | 'lower'
  | 'upper-edge'
  | 'lower-edge'
  | 'slider';

export interface ZipperGeometrySample {
  readonly region: ZipperRegion;
  readonly closure: number;
  readonly frontX: number;
  readonly upperBoundary: number;
  readonly lowerBoundary: number;
}

/** Shared analytical zipper geometry used by the Canvas fallback and tests. */
export function resolveZipperGeometry(
  x: number,
  y: number,
  width: number,
  height: number,
  toothPitch: number,
  seamWidth: number,
  closureSharpness: number,
  zipPhase: number,
): ZipperGeometrySample {
  const pitch = Math.max(1, toothPitch);
  const seamY = height * 0.5;
  const travel = resolveZipperTravel(zipPhase);
  const frontX = travel * width;
  const transition = Math.max(0.75, pitch * (0.08 + (1 - closureSharpness) * 1.25));
  const closureBase = 1 - smoothstep(frontX - transition, frontX + transition, x);
  const closure = Math.pow(clamp01(closureBase), 0.72 + closureSharpness * 1.15);

  const local = positiveModulo(x / pitch, 1);
  const triangle = 1 - 4 * Math.abs(local - 0.5);
  const toothExponent = 0.5 + closureSharpness * 1.85;
  const shapedTooth = Math.sign(triangle) * Math.pow(Math.abs(triangle), toothExponent);
  const seamProfile = resolveZipperSeamProfile(seamWidth);
  const toothDepth = pitch * seamProfile.toothDepthScale;
  const amplitude = toothDepth * (0.18 + closure * 0.82);
  const openGap = pitch * seamProfile.openGapScale * (1 - closure);
  const upperBoundary = seamY - openGap + amplitude * Math.max(0, shapedTooth);
  const lowerBoundary = seamY + openGap - amplitude * Math.max(0, -shapedTooth);

  const sliderDistance = Math.abs(x - frontX) / Math.max(1, pitch * 0.68)
    + Math.abs(y - seamY) / Math.max(1, pitch * 0.92);
  if (sliderDistance <= 1) {
    return { region: 'slider', closure, frontX, upperBoundary, lowerBoundary };
  }

  const upperInside = y <= upperBoundary;
  const lowerInside = y >= lowerBoundary;
  let region: ZipperRegion = 'background';
  if (upperInside && lowerInside) {
    // At closure, opposed teeth overlap across the seam. The sign of the one
    // shared tooth wave selects which row is physically on top, guaranteeing
    // alternating interlock rather than two sliding chevron bands.
    region = shapedTooth >= 0 ? 'upper' : 'lower';
  } else if (upperInside) {
    region = 'upper';
  } else if (lowerInside) {
    region = 'lower';
  }

  const edgeWidth = Math.max(0.65, pitch * seamProfile.edgeWidthScale);
  if (region === 'upper' && Math.abs(y - upperBoundary) <= edgeWidth) region = 'upper-edge';
  if (region === 'lower' && Math.abs(y - lowerBoundary) <= edgeWidth) region = 'lower-edge';
  return { region, closure, frontX, upperBoundary, lowerBoundary };
}

/**
 * Zipper Color Exchange — opposed tooth rows remain separated ahead of one
 * moving closure front. Behind it, they meet into a single alternating seam:
 * upper palette material crosses below center on one tooth and lower material
 * crosses above on the next, visibly exchanging regions through true interlock.
 */
// scheme-mode: indexed — fabric sides, tooth edges, and slider use fixed palette slots
export const zipperColorExchange: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Zipper Color Exchange',
  description:
    'Opposed zipper teeth converge behind a moving closure front, alternating which palette region crosses the seam while the open side retains a visible split.',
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
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./zipper-color-exchange.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const logicalWidth = options.width / oversampleScale;
      const logicalHeight = options.height / oversampleScale;
      const granularityQuotient = getParam(options, paramDefs, 'granularity') / oversampleScale;
      // Undo the renderer's multiply/divide round trip at supported slider
      // steps; a one-ulp pitch drift can flip a whole categorical tooth pixel.
      const granularity = oversampleScale === 1
        ? granularityQuotient
        : Number(granularityQuotient.toFixed(12));
      const toothScale = getParam(options, paramDefs, 'toothScale');
      const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
      return {
        u_toothPitch: Math.max(1, minDim / Math.max(1, toothScale * granularity)),
        u_seamWidth: getParam(options, paramDefs, 'seamWidth'),
        u_closureSharpness: getParam(options, paramDefs, 'closureSharpness'),
        u_zipPhase: getParam(options, paramDefs, 'zipPhase'),
        u_logicalResolution: [logicalWidth, logicalHeight],
        u_logicalOffset: [
          (options.width - logicalWidth) * 0.5,
          (options.height - logicalHeight) * 0.5,
        ],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const toothScale = getParam(options, paramDefs, 'toothScale');
    const seamWidth = getParam(options, paramDefs, 'seamWidth');
    const closureSharpness = getParam(options, paramDefs, 'closureSharpness');
    const zipPhase = getParam(options, paramDefs, 'zipPhase');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularityQuotient = getParam(options, paramDefs, 'granularity') / oversampleScale;
    // Preserve S=1 inputs verbatim, but canonicalize expanded slider-step
    // values so the CPU and shader select identical boundary pixels.
    const granularity = oversampleScale === 1
      ? granularityQuotient
      : Number(granularityQuotient.toFixed(12));
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const toothPitch = Math.max(1, minDim / Math.max(1, toothScale * granularity));
    const colors = Array.from(
      { length: 8 },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const bucketByRegion: Record<ZipperRegion, number> = {
      background: 0,
      upper: 1,
      lower: 2,
      'upper-edge': 4,
      'lower-edge': 5,
      slider: 6,
    };

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const geometry = resolveZipperGeometry(
          x + 0.5 - offsetX,
          y + 0.5 - offsetY,
          logicalWidth,
          logicalHeight,
          toothPitch,
          seamWidth,
          closureSharpness,
          zipPhase,
        );
        const [r, g, b] = colors[bucketByRegion[geometry.region]];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
