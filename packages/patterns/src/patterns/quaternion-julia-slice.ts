import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = readonly [number, number, number];
type Quaternion = readonly [number, number, number, number];

export const QUATERNION_JULIA_MAX_ITERATIONS = 64;
const MAX_CONTOUR_BANDS = 24;
const TWO_PI = Math.PI * 2;

/** Granularity is a centered multiplicative sampling scale, not iteration growth. */
export function resolveQuaternionSliceScale(granularity: number): number {
  return 2.72 * granularity;
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'iterationLimit',
    label: 'Iteration Limit',
    min: 8,
    max: 56,
    step: 1,
    defaultValue: 28,
    modulationProfile: 'structural',
  },
  {
    type: 'slider',
    key: 'sliceW',
    label: 'Quaternion W Slice',
    min: -0.8,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'bailout',
    label: 'Escape Bailout',
    min: 2,
    max: 8,
    step: 0.25,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'contourBands',
    label: 'Escape Contour Bands',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
    modulationProfile: 'structural',
  },
  granularityParam({ label: 'Slice Granularity' }),
];

export interface QuaternionEscapeSample {
  readonly escaped: boolean;
  readonly iterations: number;
  readonly smoothIteration: number;
  readonly orbitDensity: number;
  readonly finalNormSquared: number;
}

/**
 * Embed the canvas plane obliquely in all four quaternion dimensions. This is
 * still one affine 2D slice, but unlike the former axis-aligned plane it makes
 * slice depth spatially legible instead of collapsing to a complex-Julia-like
 * silhouette with two constant hidden components.
 */
export function sampleQuaternionSlicePlane(
  x: number,
  y: number,
  sliceZ: number,
  sliceW: number,
): Quaternion {
  return [
    x * 0.91 + y * 0.08,
    y * 0.86 - x * 0.13,
    sliceZ + x * 0.31 + y * 0.17,
    sliceW - x * 0.14 + y * 0.26,
  ];
}

/**
 * Keep every seeded constant in the quaternionic, separated-island regime.
 * The small angular perturbation changes the shelves without crossing back
 * into the single connected silhouette produced by the former constant.
 */
export function resolveQuaternionJuliaConstant(seedAngle: number): Quaternion {
  return [
    0.18 + Math.cos(seedAngle * 1.7) * 0.05,
    0.68 + Math.cos(seedAngle) * 0.04,
    0.24 + Math.sin(seedAngle) * 0.05,
    0.18 + Math.sin(seedAngle * 2.3) * 0.04,
  ];
}

/**
 * A bounded quaternion Julia iteration. The four-component square is not a
 * disguised complex square: both out-of-plane components participate in every
 * step, and every call is clamped to the public workload ceiling.
 */
export function iterateQuaternionJulia(
  initial: Quaternion,
  constant: Quaternion,
  requestedIterations: number,
  bailout: number,
): QuaternionEscapeSample {
  const iterationLimit = Math.max(
    1,
    Math.min(QUATERNION_JULIA_MAX_ITERATIONS, Math.round(requestedIterations)),
  );
  const escapeRadius = Math.max(1.01, Math.min(16, bailout));
  const escapeSquared = escapeRadius * escapeRadius;
  let [a, b, c, d] = initial;
  const [ca, cb, cc, cd] = constant;
  let normSquared = a * a + b * b + c * c + d * d;
  let densitySum = 0;

  for (let iteration = 0; iteration < iterationLimit; iteration++) {
    const na = a * a - b * b - c * c - d * d + ca;
    const nb = 2 * a * b + cb;
    const nc = 2 * a * c + cc;
    const nd = 2 * a * d + cd;
    a = na;
    b = nb;
    c = nc;
    d = nd;
    normSquared = a * a + b * b + c * c + d * d;

    // A bounded orbit-density accumulator gives early-escape points a soft
    // spatial field instead of reducing the result to a binary silhouette.
    densitySum += Math.exp(-Math.abs(normSquared - 1.35) * 0.72);
    if (normSquared > escapeSquared) {
      const radius = Math.sqrt(Math.max(normSquared, 1.000001));
      const smoothIteration = iteration + 1
        - Math.log(Math.max(1e-9, Math.log(radius))) / Math.LN2;
      return {
        escaped: true,
        iterations: iteration + 1,
        smoothIteration: Math.max(0, smoothIteration),
        orbitDensity: densitySum / (iteration + 1),
        finalNormSquared: normSquared,
      };
    }
  }

  return {
    escaped: false,
    iterations: iterationLimit,
    smoothIteration: iterationLimit,
    orbitDensity: densitySum / iterationLimit,
    finalNormSquared: normSquared,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ];
}

/**
 * Quaternion Julia Slice — a two-dimensional affine slice through a genuine
 * four-component Julia set. Smooth escape time and a bounded orbit-density
 * integral expose nested bulbous islands and spatial contour shelves rather
 * than the hard inside/outside silhouette of the standard complex-plane set.
 */
// scheme-mode: cyclic — successive escape-density shelves traverse the shuffled foreground ramp
export const quaternionJuliaSlice: PatternGenerator = {
  name: 'quaternion-julia-slice',
  schemeMode: 'cyclic',
  displayName: 'Quaternion Julia Slice',
  description:
    'A bounded affine slice through quaternion Julia space, where smooth escape density resolves bulbous islands into nested spatial contour shelves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const iterationLimit = Math.max(
      1,
      Math.min(
        QUATERNION_JULIA_MAX_ITERATIONS,
        Math.round(getParam(options, paramDefs, 'iterationLimit')),
      ),
    );
    const sliceW = getParam(options, paramDefs, 'sliceW');
    const bailout = getParam(options, paramDefs, 'bailout');
    const contourBands = Math.max(
      1,
      Math.min(MAX_CONTOUR_BANDS, Math.round(getParam(options, paramDefs, 'contourBands'))),
    );
    const granularity = getParam(options, paramDefs, 'granularity');
    const minDim = Math.max(1, Math.min(width, height));
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const fieldScale = resolveQuaternionSliceScale(granularity);

    // The seed perturbs a bounded four-dimensional constant without leaving
    // the separated-island regime. No vector component can vanish, keeping
    // the slice genuinely quaternionic for every deterministic seed.
    const seedAngle = rand() * TWO_PI;
    const constant = resolveQuaternionJuliaConstant(seedAngle);
    const sliceZ = 0.1 + Math.sin(seedAngle * 0.73) * 0.07;
    const background = hexToRgb(bg) as Rgb;
    const foreground = (fgColors.length > 0 ? fgColors : [bg])
      .map((color) => hexToRgb(color) as Rgb);

    const image = ctx.createImageData(width, height);
    const data = image.data;
    for (let y = 0; y < height; y++) {
      const py = (y + 0.5 - centerY) / minDim * fieldScale;
      for (let x = 0; x < width; x++) {
        const px = (x + 0.5 - centerX) / minDim * fieldScale;
        const sample = iterateQuaternionJulia(
          sampleQuaternionSlicePlane(px, py, sliceZ, sliceW),
          constant,
          iterationLimit,
          bailout,
        );

        const escapeRatio = clamp01(sample.smoothIteration / iterationLimit);
        const density = clamp01(sample.orbitDensity);
        const finalRadius = Math.sqrt(Math.max(0, sample.finalNormSquared));
        const retainedRadius = 1 - clamp01(finalRadius / Math.max(1.01, bailout));
        const islandWeight = sample.escaped
          ? clamp01(Math.pow(escapeRatio, 0.72) * 0.72 + density * 0.42)
          : clamp01(0.58 + density * 0.31 + retainedRadius * 0.22);
        const bandCoordinate = clamp01(
          sample.escaped
            ? escapeRatio * 0.61 + density * 0.34
            : density * 0.62 + retainedRadius * 0.38,
        );
        const band = Math.min(contourBands - 1, Math.floor(bandCoordinate * contourBands));
        const color = foreground[band % foreground.length];
        const shelf = bandCoordinate * contourBands - Math.floor(bandCoordinate * contourBands);
        const contourLift = 0.72 + 0.28 * (1 - Math.abs(shelf * 2 - 1));
        const mixed = mixRgb(background, color, islandWeight * contourLift);

        const index = (y * width + x) * 4;
        data[index] = Math.round(mixed[0]);
        data[index + 1] = Math.round(mixed[1]);
        data[index + 2] = Math.round(mixed[2]);
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
