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
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'mobius-ribbon-conveyor';
const TWO_PI = Math.PI * 2;
const FOUR_PI = Math.PI * 4;
const CARRIER_LIMIT = TWO_PI;

export const MOBIUS_MAX_LONGITUDINAL_SEGMENTS = 192;
export const MOBIUS_MAX_TRANSVERSE_SEGMENTS = 24;
export const MOBIUS_SHADER_MAX_SAMPLES = 96;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    min: 0.12,
    max: 0.58,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    type: 'slider',
    key: 'twistDepth',
    label: 'Half-Twist Depth',
    min: 0.15,
    max: 1.35,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'perspective',
    label: 'Perspective',
    min: 0,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'conveyorPhase',
    label: 'Conveyor Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Surface Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  conveyorPhase: {
    paramKey: 'conveyorPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // The raw depth-PI bipolar carrier spans 2PI once. Rendering maps that raw
    // carrier to 2x physical phase, preserving the ribbon's full 4PI double
    // cover without driving the shipped centers into the slider rails.
    depths: [Math.PI],
  },
};

export interface MobiusPoint3d {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Standard one-sided half-twist embedding. Its defining seam identity is
 * P(u + 2pi, v) = P(u, -v); twistDepth changes only visible depth, never the
 * half-turn count that establishes the topology.
 */
export function sampleMobiusRibbonPoint(
  u: number,
  v: number,
  twistDepth: number,
): MobiusPoint3d {
  const radius = 0.68;
  const halfAngle = u * 0.5;
  const radial = radius + v * Math.cos(halfAngle);
  return {
    x: radial * Math.cos(u),
    y: radial * Math.sin(u),
    z: v * Math.sin(halfAngle) * twistDepth,
  };
}

/** Canonicalize on the 4pi double cover so both loop endpoints are exact. */
export function canonicalMobiusPhase(phase: number): number {
  const wrapped = ((phase + TWO_PI) % FOUR_PI + FOUR_PI) % FOUR_PI;
  return wrapped - TWO_PI;
}

/** Transverse location of the moving rail on the strip's double cover. */
export function mobiusConveyorStripeCenter(u: number, phase: number): number {
  return 0.58 * Math.sin((u - canonicalMobiusPhase(phase)) * 0.5);
}

export interface MobiusTessellationBudget {
  readonly longitudinalSegments: number;
  readonly transverseSegments: number;
  readonly shaderSamples: number;
}

export function resolveMobiusTessellation(granularity: number): MobiusTessellationBudget {
  return {
    longitudinalSegments: Math.max(
      20,
      Math.min(MOBIUS_MAX_LONGITUDINAL_SEGMENTS, Math.round(48 * granularity)),
    ),
    transverseSegments: Math.max(
      4,
      Math.min(MOBIUS_MAX_TRANSVERSE_SEGMENTS, Math.round(6 * granularity)),
    ),
    shaderSamples: Math.max(
      24,
      Math.min(MOBIUS_SHADER_MAX_SAMPLES, Math.round(48 * granularity)),
    ),
  };
}

interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
}

interface SurfaceCell {
  readonly points: readonly [ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint];
  readonly depth: number;
  readonly colorIndex: number;
  readonly alpha: number;
}

function projectMobiusPoint(point: MobiusPoint3d, perspective: number): ProjectedPoint {
  const yaw = -0.31;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const yawX = point.x * cy - point.y * sy;
  const yawY = point.x * sy + point.y * cy;
  const pitch = 0.92;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const screenY = yawY * cp - point.z * sp;
  const depth = yawY * sp + point.z * cp;
  const perspectiveScale = 1 / Math.max(0.52, 1.15 - depth * perspective * 0.52);
  return {
    x: yawX * perspectiveScale,
    y: screenY * perspectiveScale,
    depth,
  };
}

function positiveIndex(index: number, length: number): number {
  return ((index % length) + length) % length;
}

/**
 * Möbius Ribbon Conveyor — a tessellated half-twisted band whose moving color
 * rail lives on the strip's 4pi double cover. Halfway through the loop the rail
 * returns to the same longitude on the opposite transverse orientation; only
 * after the second lap does it recover its starting side.
 */
// scheme-mode: cyclic — the moving rail and transverse material bands cycle through the foreground ramp
export const mobiusRibbonConveyor: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Möbius Ribbon Conveyor',
  description:
    'A palette rail travels the four-pi double cover of a one-sided half-twisted band, visibly reversing its transverse orientation after the first lap.',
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
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./mobius-ribbon-conveyor.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const logicalWidth = options.width / oversampleScale;
      const logicalHeight = options.height / oversampleScale;
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      return {
        u_ribbonWidth: getParam(options, paramDefs, 'ribbonWidth'),
        u_twistDepth: getParam(options, paramDefs, 'twistDepth'),
        u_perspective: getParam(options, paramDefs, 'perspective'),
        // Keep the raw host carrier in the uniform. The fragment shader applies
        // the same single 2x physical-phase mapping as the CPU fallback.
        u_conveyorPhase: getParam(options, paramDefs, 'conveyorPhase'),
        u_sampleCount: resolveMobiusTessellation(granularity).shaderSamples,
        u_logicalResolution: [logicalWidth, logicalHeight],
        u_logicalOffset: [
          (options.width - logicalWidth) * 0.5,
          (options.height - logicalHeight) * 0.5,
        ],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const ribbonWidth = getParam(options, paramDefs, 'ribbonWidth');
    const twistDepth = getParam(options, paramDefs, 'twistDepth');
    const perspective = getParam(options, paramDefs, 'perspective');
    const conveyorPhase = canonicalMobiusPhase(
      getParam(options, paramDefs, 'conveyorPhase') * 2,
    );
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const budget = resolveMobiusTessellation(granularity);
    const halfWidth = ribbonWidth * 0.5;
    const cells: SurfaceCell[] = [];

    for (let segment = 0; segment < budget.longitudinalSegments; segment++) {
      const u0 = TWO_PI * segment / budget.longitudinalSegments;
      const u1 = TWO_PI * (segment + 1) / budget.longitudinalSegments;
      const um = (u0 + u1) * 0.5;
      for (let strip = 0; strip < budget.transverseSegments; strip++) {
        const v0n = strip / budget.transverseSegments * 2 - 1;
        const v1n = (strip + 1) / budget.transverseSegments * 2 - 1;
        const vm = (v0n + v1n) * 0.5;
        const p00 = projectMobiusPoint(
          sampleMobiusRibbonPoint(u0, v0n * halfWidth, twistDepth),
          perspective,
        );
        const p10 = projectMobiusPoint(
          sampleMobiusRibbonPoint(u1, v0n * halfWidth, twistDepth),
          perspective,
        );
        const p11 = projectMobiusPoint(
          sampleMobiusRibbonPoint(u1, v1n * halfWidth, twistDepth),
          perspective,
        );
        const p01 = projectMobiusPoint(
          sampleMobiusRibbonPoint(u0, v1n * halfWidth, twistDepth),
          perspective,
        );

        // This rail is a well-defined line on the Möbius quotient: at the seam
        // both its transverse coordinate and the strip coordinate reverse.
        const stripeCenter = mobiusConveyorStripeCenter(um, conveyorPhase);
        const stripeDistance = Math.abs(vm - stripeCenter);
        const isConveyorStripe = stripeDistance < 0.19;
        const baseIndex = Math.floor((vm + 1) * fg.length * 0.5 + um / Math.PI);
        const railIndex = Math.floor((um - conveyorPhase) / TWO_PI * fg.length) + 3;
        const depth = (p00.depth + p10.depth + p11.depth + p01.depth) * 0.25;
        cells.push({
          points: [p00, p10, p11, p01],
          depth,
          colorIndex: isConveyorStripe ? railIndex : baseIndex,
          alpha: isConveyorStripe ? 0.98 : 0.7 + Math.max(0, Math.min(0.2, depth * 0.14 + 0.1)),
        });
      }
    }

    cells.sort((left, right) => left.depth - right.depth);
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const scale = minDim * 0.57;
    const centerX = offsetX + logicalWidth * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;
    ctx.lineJoin = 'round';

    for (const cell of cells) {
      const [a, b, c, d] = cell.points;
      const [r, g, bColor] = fg[positiveIndex(cell.colorIndex, fg.length)];
      ctx.globalAlpha = cell.alpha;
      ctx.fillStyle = `rgb(${r},${g},${bColor})`;
      ctx.beginPath();
      ctx.moveTo(centerX + a.x * scale, centerY + a.y * scale);
      ctx.lineTo(centerX + b.x * scale, centerY + b.y * scale);
      ctx.lineTo(centerX + c.x * scale, centerY + c.y * scale);
      ctx.lineTo(centerX + d.x * scale, centerY + d.y * scale);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  },
};
