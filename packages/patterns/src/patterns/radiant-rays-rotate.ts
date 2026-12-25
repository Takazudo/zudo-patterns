/**
 * radiant-rays-rotate — tail-less radiant thought rays slowly rotating.
 *
 * Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226.
 *
 * Pure analytic polar pattern (no Worley / no fbm — like depth-tunnel-round).
 * Each pixel is mapped to an angle about the canvas center; the angle is
 * quantized into `rayCount` wedge segments. Alternating wedges are painted as
 * radiant rays (palette-tinted), the wedges between them stay the open base
 * color — so the field reads as tail-less rays radiating from a thought. A
 * small central disc stays base (the "thought" core). The host-resolved
 * `rotatePhase` param slowly rotates the whole fan.
 *
 * Motion comes entirely from the host-resolved `rotatePhase` param — the shader
 * and generate() contain NO time math. At rotatePhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch (hard floor()
 * bucketing on both paths).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'radiant-rays-rotate';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
// Small central core radius (normalized by short edge) kept open as the thought
// core. Technical floor — not a meaningful visual tweak, kept hardcoded.
const CORE_RADIUS = 0.06;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Angular rotation offset (in ray-segment units) added to the angular band
  // coordinate. Host pre-resolves modulation into this value before calling
  // buildUniforms / generate(). NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'rotatePhase',
    label: 'Rotate Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of radiant ray wedges around the fan. Folded with granularity into
  // the ray count (more granularity = more, thinner rays).
  {
    type: 'slider',
    key: 'rayCount',
    label: 'Ray Count',
    min: 4,
    max: 48,
    step: 1,
    defaultValue: 16,
  },
  // Duty cycle — fraction of each wedge that is a lit ray (rest stays open).
  {
    type: 'slider',
    key: 'rayDuty',
    label: 'Ray Duty',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps rotatePhase linearly across exactly one ray
 * segment per 4s loop, so the fan rotates continuously. The pattern is periodic
 * with period 1 in ray-segment units, so advancing by one whole segment
 * reproduces the start frame — the seam is invisible and `loopable: true`
 * holds. Integer rate guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotatePhase: {
    paramKey: 'rotatePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full ray segment per loop → seamless slow rotation
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — lit ray wedges cycle through palette[1..7]; base open.
export const radiantRaysRotate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Radiant Rays Rotate',
  description:
    'Tail-less radiant thought rays fanning out from a central core and rotating slowly, with open gaps between the palette-tinted rays.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one atan + a couple of arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./radiant-rays-rotate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      // Granularity folds into the ray count (lint checks the key is here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotatePhase = getParam(options, paramDefs, 'rotatePhase');
      const rayCount = getParam(options, paramDefs, 'rayCount');
      const rayDuty = getParam(options, paramDefs, 'rayDuty');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_rayCount: rayCount * granularity, // granularity folded here
        u_rotatePhase: rotatePhase, // already-resolved phase
        u_rayDuty: rayDuty,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // At rotatePhase=0 (neutral) the static output must match the GPU
  // u_modActive==0.0 branch pixel-for-pixel.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const rayCount = Math.fround(
      getParam(options, paramDefs, 'rayCount') * granularity,
    );
    const rayDuty = getParam(options, paramDefs, 'rayDuty');

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const rotatePhase = getParam(options, paramDefs, 'rotatePhase');

    // Pre-parse palette colors (index 0 = open base, 1..7 = ray colors).
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width / 2)) / shortEdge);

        const rm = Math.fround(Math.sqrt(Math.fround(px * px + py * py)));
        const angle = Math.atan2(py, px);

        // Angular band coordinate in ray-segment units, with rotation applied.
        const ang01 = Math.fround(Math.fround(angle / TWO_PI) + 0.5);
        const band = Math.fround(Math.fround(ang01 * rayCount) + rotatePhase);

        // fract(band) is the within-wedge position; lit when < rayDuty.
        const bandFloor = Math.floor(band);
        const frac = Math.fround(band - bandFloor);
        const lit = frac < rayDuty;
        // Inside the central core the rays are not drawn (open thought core).
        const inCore = rm < CORE_RADIUS;

        // Ray color cycles through palette[1..7] by wedge index — hard floor()
        // bucket, matching the GPU u_modActive==0.0 branch.
        const wedge = ((bandFloor % 7) + 7) % 7; // 0..6
        const rayIdx = wedge + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (lit && !inCore) {
          [r, g, b] = colors[rayIdx];
        } else {
          r = br0;
          g = bg0;
          b = bb0;
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
