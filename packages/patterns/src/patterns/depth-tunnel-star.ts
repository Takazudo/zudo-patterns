/**
 * depth-tunnel-star.ts — pseudo-3D N-point star tunnel (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch-30 sub pgen#2638.
 *
 * Same depth-tunnel technique, but the cross-section radius metric is
 * length(p) / (1 + amp*cos(N*angle)), giving an N-point star cross-section
 * (the wall bulges in/out with the angle). depth = k / radiusMetric, scrolled
 * longitudinally by a modulatable phase param (`depthScroll`); walls texed with
 * palette bands of (depth) and (angle), darkened toward large radius. NO time
 * math — host-resolved.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'depth-tunnel-star';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depthScroll',
    label: 'Depth Scroll',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders — seedRandomize:false (0 draws), not modulatable.
  {
    type: 'slider',
    key: 'angularSegments',
    label: 'Angular Segments',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'depthFactor',
    label: 'Depth Factor',
    min: 0.1,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'wallDarken',
    label: 'Wall Darken',
    min: 0,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  // Star-specific structural sliders: point count and wall-bulge amplitude.
  {
    type: 'slider',
    key: 'starPoints',
    label: 'Star Points',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'starAmp',
    label: 'Star Amplitude',
    min: 0,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  depthScroll: {
    paramKey: 'depthScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full longitudinal band per loop → seamless forward rush
  },
};

/** N-point star cross-section radius metric. angle is the polar angle of p. */
function radiusMetric(
  px: number,
  py: number,
  angle: number,
  starPoints: number,
  starAmp: number,
): number {
  const len = Math.sqrt(px * px + py * py);
  return len / (1 + starAmp * Math.cos(starPoints * angle));
}

// scheme-mode: indexed — tunnel walls cycle through palette[0..7]
export const depthTunnelStar: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Depth Tunnel (Star)',
  description: 'Pseudo-3D 5-point star tunnel rushing into the screen',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': sqrt + atan + a cos + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./depth-tunnel-star.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const depthScroll = getParam(options, paramDefs, 'depthScroll');
      const depthFactor = getParam(options, paramDefs, 'depthFactor');
      const angularSegments = getParam(options, paramDefs, 'angularSegments');
      const wallDarken = getParam(options, paramDefs, 'wallDarken');
      const starPoints = getParam(options, paramDefs, 'starPoints');
      const starAmp = getParam(options, paramDefs, 'starAmp');
      return {
        u_depthK: depthFactor * granularity, // depthFactor + granularity folded here
        u_depthScroll: depthScroll,
        u_angularSegments: angularSegments,
        u_wallDarken: wallDarken,
        u_starPoints: starPoints,
        u_starAmp: starAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const depthFactor = getParam(options, paramDefs, 'depthFactor');
    const depthK = depthFactor * granularity;
    const depthScroll = getParam(options, paramDefs, 'depthScroll');
    const angularSegments = getParam(options, paramDefs, 'angularSegments');
    const wallDarken = getParam(options, paramDefs, 'wallDarken');
    const starPoints = getParam(options, paramDefs, 'starPoints');
    const starAmp = getParam(options, paramDefs, 'starAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const angle = Math.atan2(py, px);
        const rm = Math.max(
          radiusMetric(px, py, angle, starPoints, starAmp),
          RADIUS_FLOOR,
        );

        const depth = depthK / rm + depthScroll;
        const ang01 = angle / TWO_PI + 0.5;
        const band = depth + Math.floor(ang01 * angularSegments);

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const dark = 1 / (1 + rm * wallDarken);

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
