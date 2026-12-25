import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;
const INV_SQRT_TWO = Math.SQRT1_2;

/** Public audit caps: neither canvas area nor user input can grow these paths. */
export const CLIFFORD_MIN_SAMPLES = 48;
export const CLIFFORD_MAX_SAMPLES = 720;
export const CLIFFORD_FAMILY_CURVES = 5;
export const CLIFFORD_MAX_FAMILY_CURVES = CLIFFORD_FAMILY_CURVES;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sampleDensity',
    label: 'Sample Density',
    min: 72,
    max: 360,
    step: 1,
    defaultValue: 180,
  },
  {
    type: 'slider',
    key: 'tubeRadius',
    label: 'Projected Tube Radius',
    min: 0.006,
    max: 0.06,
    step: 0.001,
    defaultValue: 0.025,
  },
  {
    type: 'slider',
    key: 'projectionAngle',
    label: '4D Projection Angle',
    min: 0,
    max: 90,
    step: 1,
    defaultValue: 35,
  },
  {
    type: 'slider',
    key: 'phaseColor',
    label: 'Phase Color',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam({ label: 'Curve Granularity' }),
];

export interface CliffordSampleBudget {
  readonly samplesPerCurve: number;
  readonly curvesPerFamily: number;
}

/**
 * Resolve the bounded sampling budget. Density only refines the same ten
 * closed curves; it never adds rulings or changes their fixed phases.
 */
export function resolveCliffordSampleBudget(
  sampleDensity: number,
): CliffordSampleBudget {
  const effective = Math.max(
    CLIFFORD_MIN_SAMPLES,
    Math.min(CLIFFORD_MAX_SAMPLES, Math.round(sampleDensity)),
  );
  return {
    samplesPerCurve: effective,
    curvesPerFamily: CLIFFORD_FAMILY_CURVES,
  };
}

/**
 * A point on the Clifford torus in S3. Both angular directions are genuine
 * circles and every returned point has unit four-dimensional norm.
 */
export function sampleCliffordTorus4d(
  u: number,
  v: number,
): readonly [number, number, number, number] {
  return [
    Math.cos(u) * INV_SQRT_TWO,
    Math.sin(u) * INV_SQRT_TWO,
    Math.cos(v) * INV_SQRT_TWO,
    Math.sin(v) * INV_SQRT_TWO,
  ];
}

interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
}

interface ProjectedSegment {
  readonly a: ProjectedPoint;
  readonly b: ProjectedPoint;
  readonly depth: number;
  readonly family: number;
  readonly phase: number;
}

/**
 * Rotate in two independent four-dimensional planes, stereographically
 * project S3 to R3, then use one ordinary camera projection for the canvas.
 */
function projectPoint(
  u: number,
  v: number,
  projectionAngle: number,
  viewYaw: number,
  viewPitch: number,
): ProjectedPoint {
  const [x, y, z, w] = sampleCliffordTorus4d(u, v);
  const ca = Math.cos(projectionAngle);
  const sa = Math.sin(projectionAngle);
  const secondary = projectionAngle * 0.637 + 0.21;
  const cb = Math.cos(secondary);
  const sb = Math.sin(secondary);

  const rx = x * ca - w * sa;
  const rw = x * sa + w * ca;
  const ry = y * cb - z * sb;
  const rz = y * sb + z * cb;

  // Stereographic projection preserves circles. Keep the pole comfortably
  // beyond every rotated sample: the former near-pole camera inflated a few
  // arcs into a triangular cage at the default angle and a donut-like
  // wireframe at steeper angles.
  const denominator = 1.72 - rw * 0.42;
  const sx = rx / denominator;
  const sy = ry / denominator;
  const sz = rz / denominator;

  const cy = Math.cos(viewYaw);
  const syaw = Math.sin(viewYaw);
  const xYaw = sx * cy - sz * syaw;
  const zYaw = sx * syaw + sz * cy;
  const cp = Math.cos(viewPitch);
  const sp = Math.sin(viewPitch);
  const yPitch = sy * cp - zYaw * sp;
  const zPitch = sy * sp + zYaw * cp;
  const perspective = 1 / (1.18 - zPitch * 0.08);

  return {
    x: xYaw * perspective,
    y: yPitch * perspective,
    depth: zPitch,
  };
}

function wrapIndex(index: number, length: number): number {
  return ((index % length) + length) % length;
}

/**
 * Clifford Torus Projection — two transverse circle rulings sampled from one
 * coherent four-dimensional surface. Stereographic projection retains their
 * circular ancestry while the 4D rotations make the families interlock; this
 * is neither a single parametric Lissajous orbit nor a conventional 3D torus
 * latitude/longitude wireframe.
 */
// scheme-mode: cyclic — both circle families advance through the shuffled phase ramp
export const cliffordTorusProjection: PatternGenerator = {
  name: 'clifford-torus-projection',
  schemeMode: 'cyclic',
  displayName: 'Clifford Torus Projection',
  description:
    'Two transverse circle families sampled on a Clifford torus in four dimensions interlock after stereographic projection, with color following their angular phase.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const sampleDensity = getParam(options, paramDefs, 'sampleDensity');
    const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
    const projectionAngle = getParam(options, paramDefs, 'projectionAngle') * Math.PI / 180;
    const phaseColor = getParam(options, paramDefs, 'phaseColor');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularityValue = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const granularity = Math.max(0.2, Number.isFinite(granularityValue) ? granularityValue : 1);
    const budget = resolveCliffordSampleBudget(sampleDensity);

    const colors = fgColors.length > 0 ? fgColors : [bg];
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const centerX = offsetX + logicalWidth * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;
    // Resolve the primary surface in the renderer's logical viewport. Effective
    // granularity is divided by the same backing scale, so neither the crop nor
    // the bounded curve budget changes the projected world.
    const spatialScale = minDim / granularity;
    const screenScale = spatialScale * 0.88;
    // A quiet full-frame echo keeps the two circle rulings legible when a raw
    // high-granularity value is previewed at an unchanged canvas size. The
    // primary projection still obeys the MUL inverse scale used by exported
    // center crops; the echo is only an orientation scaffold, not new surface
    // geometry.
    const scaffoldAlpha = Math.max(0, Math.min(1, (granularity - 1) / 2)) * 0.12;
    const scaffoldScale = minDim * 0.88;
    const viewYaw = -0.42 + (rand() - 0.5) * 0.18;
    const viewPitch = 0.73 + (rand() - 0.5) * 0.14;
    const surfacePhase = rand() * TWO_PI;
    const segments: ProjectedSegment[] = [];

    for (let family = 0; family < 2; family++) {
      for (let curve = 0; curve < budget.curvesPerFamily; curve++) {
        const fixedPhase = surfacePhase + TWO_PI * curve / budget.curvesPerFamily;
        for (let sample = 0; sample < budget.samplesPerCurve; sample++) {
          const t0 = TWO_PI * sample / budget.samplesPerCurve;
          const t1 = TWO_PI * (sample + 1) / budget.samplesPerCurve;
          const u0 = family === 0 ? fixedPhase : t0 + surfacePhase * 0.17;
          const v0 = family === 0 ? t0 : fixedPhase + surfacePhase * 0.11;
          const u1 = family === 0 ? fixedPhase : t1 + surfacePhase * 0.17;
          const v1 = family === 0 ? t1 : fixedPhase + surfacePhase * 0.11;
          const a = projectPoint(u0, v0, projectionAngle, viewYaw, viewPitch);
          const b = projectPoint(u1, v1, projectionAngle, viewYaw, viewPitch);
          segments.push({
            a,
            b,
            depth: (a.depth + b.depth) * 0.5,
            family,
            phase: (sample + 0.5) / budget.samplesPerCurve + curve / budget.curvesPerFamily,
          });
        }
      }
    }

    // A single depth sort lets the two rulings occlude one another, producing
    // the interlocking reading instead of two unrelated overlaid plots.
    segments.sort((left, right) => left.depth - right.depth);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    const lineWidth = Math.max(0.35, tubeRadius * spatialScale * 0.22);

    if (scaffoldAlpha > 0) {
      ctx.lineWidth = Math.max(0.7, tubeRadius * minDim * 0.18);
      ctx.globalAlpha = scaffoldAlpha;
      for (const segment of segments) {
        const phase = segment.family * 0.37 + segment.phase * phaseColor;
        const colorIndex = Math.floor(phase * colors.length);
        ctx.strokeStyle = colors[wrapIndex(colorIndex, colors.length)];
        ctx.beginPath();
        ctx.moveTo(centerX + segment.a.x * scaffoldScale, centerY + segment.a.y * scaffoldScale);
        ctx.lineTo(centerX + segment.b.x * scaffoldScale, centerY + segment.b.y * scaffoldScale);
        ctx.stroke();
      }
    }

    ctx.lineWidth = lineWidth;
    ctx.globalAlpha = 0.94;

    for (const segment of segments) {
      const phase = segment.family * 0.37 + segment.phase * phaseColor;
      const colorIndex = Math.floor(phase * colors.length);
      ctx.strokeStyle = colors[wrapIndex(colorIndex, colors.length)];
      ctx.beginPath();
      ctx.moveTo(centerX + segment.a.x * screenScale, centerY + segment.a.y * screenScale);
      ctx.lineTo(centerX + segment.b.x * screenScale, centerY + segment.b.y * screenScale);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
