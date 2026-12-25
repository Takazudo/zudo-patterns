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

type Rgb = readonly [number, number, number];

const PATTERN_NAME = 'conformal-square-disk-flow';
const PI = Math.PI;
const TWO_PI = PI * 2;
const CARRIER_LIMIT = TWO_PI;
const CARRIER_WARP = 1.55;
const VIEW_SCALE = 1.28;
const PREVIEW_GRID_ALPHA = 0.11;
const PREVIEW_BOUNDARY_ALPHA = 0.48;
const MAX_TARGET_RADIUS_SQUARED = 1.205 * 1.205;

export const CONFORMAL_MAX_INVERSE_ITERATIONS = 8;
export const CONFORMAL_MAX_GRID_DENSITY = 160;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Orthogonal Grid Density',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'mappingStrength',
    label: 'Square Mapping Strength',
    min: 0,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Grid Line Width',
    min: 0.4,
    max: 3.5,
    step: 0.1,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'mapPhase',
    label: 'Map Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Grid Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  mapPhase: {
    paramKey: 'mapPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [PI],
  },
};

export interface ComplexPoint {
  readonly x: number;
  readonly y: number;
}

export interface ConformalInverseResult extends ComplexPoint {
  readonly residual: number;
  readonly iterations: number;
}

function complexPower4(x: number, y: number): ComplexPoint {
  const x2 = x * x - y * y;
  const y2 = 2 * x * y;
  return {
    x: x2 * x2 - y2 * y2,
    y: 2 * x2 * y2,
  };
}

/**
 * Fourfold analytic disk deformation w = z - a*z^5/5. Because its complex
 * derivative is 1-a*z^4, the map obeys the Cauchy-Riemann equations exactly;
 * a < 1 keeps the derivative nonzero throughout the open unit disk. Boundary
 * diagonals expand while cardinal midpoints contract, approximating a square.
 */
export function mapConformalSquareDiskPoint(
  x: number,
  y: number,
  amount: number,
): ComplexPoint {
  const a = Math.max(0, Math.min(0.95, amount));
  const fourth = complexPower4(x, y);
  const fifthX = fourth.x * x - fourth.y * y;
  const fifthY = fourth.x * y + fourth.y * x;
  return {
    x: x - a * fifthX / 5,
    y: y - a * fifthY / 5,
  };
}

export function resolveConformalMapAmount(
  mappingStrength: number,
  mapPhase: number,
): number {
  const strength = Math.max(0, Math.min(0.95, mappingStrength));
  const carrierAngle = TWO_PI * positiveFraction(mapPhase / (2 * CARRIER_LIMIT));
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return strength * (0.5 + Math.sin(warpedAngle) * 0.5);
}

/**
 * Fixed-cap inverse for fragment-style sampling. Newton steps are length
 * limited, making pathological outside pixels finite and deterministic.
 */
export function invertConformalSquareDiskPoint(
  targetX: number,
  targetY: number,
  amount: number,
  requestedIterations = CONFORMAL_MAX_INVERSE_ITERATIONS,
): ConformalInverseResult {
  const a = Math.max(0, Math.min(0.95, amount));
  const iterations = Math.max(
    1,
    Math.min(CONFORMAL_MAX_INVERSE_ITERATIONS, Math.round(requestedIterations)),
  );
  let x = Number.isFinite(targetX) ? targetX : 0;
  let y = Number.isFinite(targetY) ? targetY : 0;

  for (let iteration = 0; iteration < iterations; iteration++) {
    const mapped = mapConformalSquareDiskPoint(x, y, a);
    const fx = mapped.x - targetX;
    const fy = mapped.y - targetY;
    const fourth = complexPower4(x, y);
    const derivativeX = 1 - a * fourth.x;
    const derivativeY = -a * fourth.y;
    const denominator = Math.max(
      1e-8,
      derivativeX * derivativeX + derivativeY * derivativeY,
    );
    let stepX = (fx * derivativeX + fy * derivativeY) / denominator;
    let stepY = (fy * derivativeX - fx * derivativeY) / denominator;
    const stepLength = Math.hypot(stepX, stepY);
    if (stepLength > 0.42) {
      const scale = 0.42 / stepLength;
      stepX *= scale;
      stepY *= scale;
    }
    x -= stepX;
    y -= stepY;
  }

  const mapped = mapConformalSquareDiskPoint(x, y, a);
  return {
    x,
    y,
    residual: Math.hypot(mapped.x - targetX, mapped.y - targetY),
    iterations,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function fraction(value: number): number {
  return value - Math.floor(value);
}

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

function resolveGranularity(value: number): number {
  return Math.max(0.2, Number.isFinite(value) ? value : 1);
}

/**
 * A raw same-size high-granularity preview still needs to communicate the
 * complete square/disk domain. The exported primary grid keeps the required
 * inverse spatial scale; this amount only fades in a quiet, stable-footprint
 * context grid around it.
 */
export function resolveConformalPreviewGuideAmount(granularity: number): number {
  return clamp01((resolveGranularity(granularity) - 1) / 2);
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ];
}

interface ConformalFieldSample {
  readonly rgb: Rgb;
  readonly boundaryCoverage: number;
}

function sampleConformalField(
  targetX: number,
  targetY: number,
  amount: number,
  density: number,
  lineWidth: number,
  minDim: number,
  coordinateScale: number,
  colors: readonly Rgb[],
): ConformalFieldSample | undefined {
  // The supported analytic map sends |z| <= 1 no farther than 1 + 0.95 / 5.
  // A small residual margin lets both layers reject obvious field pixels
  // before paying for the fixed eight-step Newton inverse.
  if (targetX * targetX + targetY * targetY > MAX_TARGET_RADIUS_SQUARED) {
    return undefined;
  }
  const inverse = invertConformalSquareDiskPoint(targetX, targetY, amount);
  const radius = Math.hypot(inverse.x, inverse.y);
  if (radius > 1.002 || inverse.residual >= 0.035) return undefined;

  const gridX = (inverse.x + 1) * 0.5 * density;
  const gridY = (inverse.y + 1) * 0.5 * density;
  const distanceX = Math.abs(fraction(gridX + 0.5) - 0.5);
  const distanceY = Math.abs(fraction(gridY + 0.5) - 0.5);
  const fourth = complexPower4(inverse.x, inverse.y);
  const derivativeMagnitude = Math.max(
    0.08,
    Math.hypot(1 - amount * fourth.x, -amount * fourth.y),
  );
  const cellUnitsPerPixel = density * VIEW_SCALE * coordinateScale
    / (minDim * derivativeMagnitude);
  const halfLine = Math.max(0.002, lineWidth * 0.5 * cellUnitsPerPixel);
  const antialias = Math.max(0.002, cellUnitsPerPixel * 0.85);
  const verticalCoverage = 1 - smoothstep(
    halfLine,
    halfLine + antialias,
    distanceX,
  );
  const horizontalCoverage = 1 - smoothstep(
    halfLine,
    halfLine + antialias,
    distanceY,
  );
  const boundaryCoverage = 1 - smoothstep(
    halfLine * 0.8,
    halfLine * 0.8 + antialias,
    Math.abs(1 - radius) * density * 0.5,
  );
  const cellTint = 1 + ((Math.floor(gridX) + Math.floor(gridY)) % 6 + 6) % 6;
  let rgb = mixRgb(colors[0], colors[cellTint], 0.075);

  if (verticalCoverage > 0) {
    const slot = 1 + ((Math.floor(gridX) % 3 + 3) % 3);
    rgb = mixRgb(rgb, colors[slot], verticalCoverage);
  }
  if (horizontalCoverage > 0) {
    const slot = 4 + ((Math.floor(gridY) % 3 + 3) % 3);
    rgb = mixRgb(rgb, colors[slot], horizontalCoverage);
  }
  if (verticalCoverage > 0.35 && horizontalCoverage > 0.35) {
    rgb = mixRgb(rgb, colors[7], Math.min(verticalCoverage, horizontalCoverage));
  }
  if (boundaryCoverage > 0) {
    rgb = mixRgb(rgb, colors[7], boundaryCoverage);
  }
  return { rgb, boundaryCoverage };
}

/**
 * Conformal Square-Disk Flow — a Cartesian grid is pulled through an analytic
 * fourfold map. The grid curves as the unit disk becomes square-like, yet its
 * horizontal and vertical tangents remain locally orthogonal. This is not a
 * radial radius remap and contains neither polar spokes nor a hyperbolic rim
 * accumulation.
 */
// scheme-mode: indexed — horizontal, vertical, intersection, boundary, and field slots stay fixed
export const conformalSquareDiskFlow: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Conformal Square-Disk Flow',
  description:
    'An orthogonal Cartesian grid flows between disk and square-like boundaries through an analytic fourfold map that preserves local crossing angles.',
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
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./conformal-square-disk-flow.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const logicalWidth = options.width / oversampleScale;
      const logicalHeight = options.height / oversampleScale;
      const granularity = resolveGranularity(
        getParam(options, paramDefs, 'granularity') / oversampleScale,
      );
      const density = getParam(options, paramDefs, 'gridDensity');
      return {
        u_gridDensity: Math.max(2, Math.min(CONFORMAL_MAX_GRID_DENSITY, density)),
        u_granularity: granularity,
        u_mappingStrength: getParam(options, paramDefs, 'mappingStrength'),
        u_lineWidth: getParam(options, paramDefs, 'lineWidth'),
        u_mapPhase: getParam(options, paramDefs, 'mapPhase'),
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

    const density = Math.max(
      2,
      Math.min(CONFORMAL_MAX_GRID_DENSITY, getParam(options, paramDefs, 'gridDensity')),
    );
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = resolveGranularity(
      getParam(options, paramDefs, 'granularity') / oversampleScale,
    );
    const amount = resolveConformalMapAmount(
      getParam(options, paramDefs, 'mappingStrength'),
      getParam(options, paramDefs, 'mapPhase'),
    );
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colors = Array.from(
      { length: 8 },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const image = ctx.createImageData(width, height);
    const data = image.data;
    const previewGuideAmount = resolveConformalPreviewGuideAmount(granularity);
    const previewDensity = Math.min(
      CONFORMAL_MAX_GRID_DENSITY,
      density * granularity,
    );

    for (let y = 0; y < height; y++) {
      const baseTargetY = (y + 0.5 - offsetY - logicalHeight * 0.5)
        / (minDim * 0.5) * VIEW_SCALE;
      for (let x = 0; x < width; x++) {
        const baseTargetX = (x + 0.5 - offsetX - logicalWidth * 0.5)
          / (minDim * 0.5) * VIEW_SCALE;
        let rgb = colors[0];

        if (previewGuideAmount > 0) {
          const preview = sampleConformalField(
            baseTargetX,
            baseTargetY,
            amount,
            previewDensity,
            lineWidth,
            minDim,
            1,
            colors,
          );
          if (preview) {
            rgb = mixRgb(rgb, preview.rgb, previewGuideAmount * PREVIEW_GRID_ALPHA);
            rgb = mixRgb(
              rgb,
              colors[7],
              previewGuideAmount * PREVIEW_BOUNDARY_ALPHA * preview.boundaryCoverage,
            );
          }
        }

        const primary = sampleConformalField(
          baseTargetX * granularity,
          baseTargetY * granularity,
          amount,
          density,
          lineWidth,
          minDim,
          granularity,
          colors,
        );
        if (primary) rgb = primary.rgb;

        const index = (y * width + x) * 4;
        data[index] = Math.round(rgb[0]);
        data[index + 1] = Math.round(rgb[1]);
        data[index + 2] = Math.round(rgb[2]);
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
