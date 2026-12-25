/**
 * retro-grid-drive.ts — retro perspective floor grid driving toward the viewer
 * (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * The lower half of the canvas is a perspective ground plane: screen-y below the
 * horizon maps to a depth coordinate (1 / distance-below-horizon), and screen-x
 * maps to a perspective-scaled lateral coordinate. Both axes are quantised into
 * grid cells whose index selects a palette band. A modulatable `drivePhase`
 * scrolls the depth coordinate so the grid rushes toward the camera. The shader
 * contains NO time math — drivePhase is host-resolved per frame.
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

const PATTERN_NAME = 'retro-grid-drive';

const PALETTE_SIZE = 8;
// Distance-below-horizon floor so the horizon line itself stays finite.
const HORIZON_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'drivePhase',
    label: 'Drive Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Lateral grid line count across the road. Folded with granularity.
  {
    type: 'slider',
    key: 'laneCount',
    label: 'Lane Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Depth band density (how fast rows compress toward the horizon).
  {
    type: 'slider',
    key: 'depthFactor',
    label: 'Depth Factor',
    min: 0.1,
    max: 2,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Horizon height as a fraction of canvas height (0.5 = middle).
  {
    type: 'slider',
    key: 'horizon',
    label: 'Horizon',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  drivePhase: {
    paramKey: 'drivePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full depth band per loop → seamless forward drive
  },
};

// scheme-mode: indexed — grid cells cycle through palette[0..7]
export const retroGridDrive: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Grid Drive',
  description: 'A retro perspective floor grid driving toward the viewer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of divides + floor() per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-grid-drive.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const drivePhase = getParam(options, paramDefs, 'drivePhase');
      const laneCount = getParam(options, paramDefs, 'laneCount');
      const depthFactor = getParam(options, paramDefs, 'depthFactor');
      const horizon = getParam(options, paramDefs, 'horizon');

      return {
        u_drivePhase: drivePhase,
        u_laneCount: laneCount * granularity, // laneCount + granularity folded
        u_depthFactor: depthFactor,
        u_horizon: horizon,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const drivePhase = getParam(options, paramDefs, 'drivePhase');
    const laneCount = getParam(options, paramDefs, 'laneCount') * granularity;
    const depthFactor = getParam(options, paramDefs, 'depthFactor');
    const horizon = getParam(options, paramDefs, 'horizon');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Normalized vertical position; below horizon = ground plane.
      const ny = y / height;
      const below = ny - horizon;
      for (let x = 0; x < width; x++) {
        let bucket: number;
        let dark: number;

        if (below <= 0) {
          // Sky above the horizon: flat background band.
          bucket = 0;
          dark = 1;
        } else {
          // Perspective depth: closer to horizon = far away (large depth).
          const dist = Math.max(below, HORIZON_FLOOR);
          const depth = depthFactor / dist + drivePhase;

          // Perspective-scaled lateral coordinate.
          const nx = (x / width - 0.5) / dist;
          const lateral = Math.floor(nx * laneCount);

          const band = Math.floor(depth) + lateral;
          const bucketRaw = Math.floor(band);
          bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

          // Fade distant rows toward the horizon.
          dark = Math.min(1, dist * 3);
        }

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
