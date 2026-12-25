/**
 * depth-tunnel-hex.ts — pseudo-3D hexagonal tunnel (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch-30 sub pgen#2638.
 *
 * Same depth-tunnel technique, but the cross-section radius metric is a
 * hexagonal distance: the max of the absolute projections onto three axes 60°
 * apart, giving a hexagonal tunnel cross-section. depth = k / radiusMetric,
 * scrolled longitudinally by a modulatable phase param (`depthScroll`); walls
 * texed with palette bands of (depth) and (angle), darkened toward large
 * radius. NO time math — host-resolved.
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

const PATTERN_NAME = 'depth-tunnel-hex';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const RADIUS_FLOOR = 0.0025;

// Hex axis components — cos/sin of 60° = 0.5 / 0.8660254. The three axes are
// (1,0), (0.5, 0.866…), (-0.5, 0.866…); the metric is the max abs projection.
const HEX_COS = 0.5;
const HEX_SIN = 0.8660254037844386;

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

/** Hexagonal cross-section radius metric (max abs projection over 3 axes). */
function radiusMetric(px: number, py: number): number {
  const a0 = Math.abs(px);
  const a1 = Math.abs(px * HEX_COS + py * HEX_SIN);
  const a2 = Math.abs(px * -HEX_COS + py * HEX_SIN);
  return Math.max(a0, Math.max(a1, a2));
}

// scheme-mode: indexed — tunnel walls cycle through palette[0..7]
export const depthTunnelHex: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Depth Tunnel (Hex)',
  description: 'Pseudo-3D hexagonal tunnel rushing into the screen',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 3 projections + atan + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./depth-tunnel-hex.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const depthScroll = getParam(options, paramDefs, 'depthScroll');
      const depthFactor = getParam(options, paramDefs, 'depthFactor');
      const angularSegments = getParam(options, paramDefs, 'angularSegments');
      const wallDarken = getParam(options, paramDefs, 'wallDarken');
      return {
        u_depthK: depthFactor * granularity, // depthFactor + granularity folded here
        u_depthScroll: depthScroll,
        u_angularSegments: angularSegments,
        u_wallDarken: wallDarken,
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

        const rm = Math.max(radiusMetric(px, py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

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
