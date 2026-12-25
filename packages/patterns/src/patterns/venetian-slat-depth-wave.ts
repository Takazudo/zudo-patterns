import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'venetian-slat-depth-wave';
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;
const REFERENCE_CANVAS_SIZE = 400;
// A little over one radian puts front, edge-on, and back faces inside even a
// small default preview while keeping the tilt progression sequential.
const ROW_PHASE_LAG = 1.18;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'slatHeight',
    label: 'Slat Height',
    min: 10,
    max: 46,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Slat Depth',
    min: 0.15,
    max: 1.25,
    step: 0.05,
    defaultValue: 0.75,
  },
  {
    type: 'slider',
    key: 'backShade',
    label: 'Back Face Shade',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'tiltPhase',
    label: 'Tilt Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Slat Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  tiltPhase: {
    paramKey: 'tiltPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // The bipolar sawtooth spans 2PI at depth PI: one exact physical slat
    // revolution, with the shipped centers safely inside the carrier rails.
    depths: [Math.PI],
  },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

export function venetianCarrierAngle(tiltPhase: number): number {
  return positiveModulo(tiltPhase / TWO_PI, 1) * TWO_PI;
}

/**
 * Resolve a canvas-relative slat pitch in pixels.
 *
 * `slatHeight` describes the pitch at the canonical 400px short edge. The
 * translate oversample path scales both the canvas and granularity together,
 * so `shortEdge / granularity` preserves the direct-render pitch in its
 * centered crop while higher granularity still produces denser slats on any
 * fixed canvas.
 */
export function resolveVenetianSlatPitch(
  width: number,
  height: number,
  slatHeight: number,
  granularity: number,
): number {
  const shortEdge = Math.max(1, Math.min(width, height));
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  return Math.max(
    1,
    (shortEdge * slatHeight) / (REFERENCE_CANVAS_SIZE * safeGranularity),
  );
}

export interface VenetianSlatPose {
  readonly row: number;
  readonly angle: number;
  readonly centerOffset: number;
  readonly depthOrder: number;
  readonly faceHalfHeight: number;
  readonly edgeHalfHeight: number;
  readonly frontFacing: boolean;
}

/** Resolve the projected 3D pose of one slat around its horizontal hinge. */
export function resolveVenetianSlatPose(
  row: number,
  pitch: number,
  depth: number,
  tiltPhase: number,
): VenetianSlatPose {
  const angle = venetianCarrierAngle(tiltPhase) + row * ROW_PHASE_LAG;
  const sine = Math.sin(angle);
  const cosine = Math.cos(angle);
  return {
    row,
    angle,
    centerOffset: sine * depth * pitch * 0.32,
    depthOrder: sine * depth,
    faceHalfHeight: pitch * 0.44 * Math.abs(cosine),
    edgeHalfHeight: pitch * (0.025 + depth * 0.065 * Math.abs(sine)),
    frontFacing: cosine >= 0,
  };
}

function shadeRgb(color: Rgb, shade: number): Rgb {
  if (shade <= 1) {
    return [color[0] * shade, color[1] * shade, color[2] * shade];
  }
  const lift = clamp01(shade - 1);
  return [
    color[0] + (255 - color[0]) * lift,
    color[1] + (255 - color[1]) * lift,
    color[2] + (255 - color[2]) * lift,
  ];
}

function rgbCss(color: Rgb): string {
  const channels = color.map((channel) => Math.round(clamp01(channel / 255) * 255));
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}

/**
 * Venetian Slat Depth Wave — horizontal slats rotate sequentially around real
 * hinge axes. Projected face height collapses at edge-on, signed cosine selects
 * the front or dark back material, sine supplies depth displacement, and
 * signed depth controls draw order wherever neighboring slats overlap.
 */
// scheme-mode: indexed — each slat owns a fixed palette slot; shading describes its face
export const venetianSlatDepthWave: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Venetian Slat Depth Wave',
  description:
    'Venetian slats tilt through edge-on one after another, swapping bright front faces for shaded backs while depth displacement changes their overlap order.',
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
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./venetian-slat-depth-wave.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_slatPitch: resolveVenetianSlatPitch(
          options.width,
          options.height,
          getParam(options, paramDefs, 'slatHeight'),
          granularity,
        ),
        u_depth: getParam(options, paramDefs, 'depth'),
        u_backShade: getParam(options, paramDefs, 'backShade'),
        u_tiltPhase: getParam(options, paramDefs, 'tiltPhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const slatHeight = getParam(options, paramDefs, 'slatHeight');
    const depth = getParam(options, paramDefs, 'depth');
    const backShade = getParam(options, paramDefs, 'backShade');
    const tiltPhase = getParam(options, paramDefs, 'tiltPhase');
    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = resolveVenetianSlatPitch(width, height, slatHeight, granularity);
    const originY = height * 0.5;

    ctx.fillStyle = paletteAt(colorScheme, 0);
    ctx.fillRect(0, 0, width, height);

    const firstRow = Math.floor(-originY / pitch) - 4;
    const lastRow = Math.ceil((height - originY) / pitch) + 4;
    const poses: Array<VenetianSlatPose & { centerY: number }> = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const pose = resolveVenetianSlatPose(row, pitch, depth, tiltPhase);
      poses.push({
        ...pose,
        centerY: originY + (row + 0.5) * pitch + pose.centerOffset,
      });
    }
    // Painter's algorithm: deeper slats first, nearest slats last. This is the
    // visible depth ordering that an opacity-only stripe wave cannot produce.
    poses.sort((a, b) => a.depthOrder - b.depthOrder || a.row - b.row);

    for (const pose of poses) {
      const base = hexToRgb(paletteAt(colorScheme, 1 + positiveModulo(pose.row, 7))) as Rgb;
      const outerHalf = pose.faceHalfHeight + pose.edgeHalfHeight;
      if (pose.centerY + outerHalf < -2 || pose.centerY - outerHalf > height + 2) continue;

      const edgeShade = 0.22 + depth * 0.14;
      ctx.fillStyle = rgbCss(shadeRgb(base, edgeShade));
      ctx.fillRect(-1, pose.centerY - outerHalf, width + 2, outerHalf * 2);

      if (pose.faceHalfHeight <= 0.12) continue;
      const sine = Math.sin(pose.angle);
      const leading = 0.5 + sine * 0.5;
      let topShade: number;
      let bottomShade: number;
      if (pose.frontFacing) {
        topShade = 0.76 + leading * 0.22;
        bottomShade = 1.08 - leading * 0.17;
      } else {
        topShade = backShade * (0.62 + leading * 0.16);
        bottomShade = backShade * (0.9 - leading * 0.12);
      }

      const faceTop = pose.centerY - pose.faceHalfHeight;
      const faceBottom = pose.centerY + pose.faceHalfHeight;
      const gradient = ctx.createLinearGradient(0, faceTop, 0, faceBottom);
      gradient.addColorStop(0, rgbCss(shadeRgb(base, topShade)));
      gradient.addColorStop(0.5, rgbCss(shadeRgb(base, (topShade + bottomShade) * 0.58)));
      gradient.addColorStop(1, rgbCss(shadeRgb(base, bottomShade)));
      ctx.fillStyle = gradient;
      ctx.fillRect(-1, faceTop, width + 2, Math.max(0.24, faceBottom - faceTop));
    }
  },
};
