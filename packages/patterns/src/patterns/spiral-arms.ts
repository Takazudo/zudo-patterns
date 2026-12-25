/**
 * spiral-arms — rotating logarithmic spiral arms (galaxy-like)
 *
 * N logarithmic spiral arms radiating from the center, each arm a band of
 * palette color. Banding is computed in polar coords as
 *   band = (theta + anglePhase + k*log(r)) * armCount / (2*PI)
 * then hard-bucketed into the palette. The modulatable `anglePhase` param adds
 * to the angle, rotating the entire spiral about the center for a seamless spin.
 *
 * Demonstrates the full animated-GLSL contract: CPU/GPU byte-match,
 * granularity honored, phase param + defaultModulations, u_modActive gate.
 *
 * GLSL Animated Patterns epic pgen#2522, sub pgen#2541.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'spiral-arms';

const TWO_PI = 2 * Math.PI;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of spiral arms (color bands per full turn). Granularity scales this
  // so the granularity knob acts as an arm-density / zoom control.
  {
    type: 'slider',
    key: 'armCount',
    label: 'Arm Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // Logarithmic twist coefficient k in  theta + k*log(r). Larger = tighter coil.
  {
    type: 'slider',
    key: 'twist',
    label: 'Twist',
    min: 0,
    max: 8,
    step: 0.1,
    defaultValue: 3,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Spiral rotation phase in radians. Host pre-resolves modulation into this
  // value before calling buildUniforms / generate(). The shader contains NO
  // time math — it just reads u_anglePhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'anglePhase',
    label: 'Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // granularity:true marks the render-path oversample key and remains
  // seed-randomized like ordinary sliders. Higher granularity → more arms.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sawtooth LFO at rate=1 ramps anglePhase linearly over the loop, spinning
 * the spiral continuously in one direction (galaxy-like) rather than rocking
 * back and forth (which a sine LFO would do). The sawtooth is bipolar [-1, 1),
 * so with depth=2π the phase sweeps a full 2π span and resets exactly at the
 * loop boundary. `rate: 1` (integer) makes the sawtooth value-seamless at the
 * seam, and because the banding wraps modulo armCount the reset is visually
 * invisible — satisfying `loopable: true`.
 */
const defaultModulations: Record<string, ParamModulation> = {
  anglePhase: {
    paramKey: 'anglePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // continuous one-directional spin per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — arms cycle through palette[0..7]
export const spiralArms: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Spiral Arms',
  description:
    'Logarithmic spiral arms radiating from center, rotating like a galaxy',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': polar transform + one log() per pixel, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./spiral-arms.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: Do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().

      // ── Granularity ────────────────────────────────────────────────────────
      // Read and fold granularity — lint checks that 'granularity' appears in
      // this function body. Higher granularity → more spiral arms.
      const granularity = getParam(options, paramDefs, 'granularity');
      const armCount = getParam(options, paramDefs, 'armCount') * granularity;
      const twist = getParam(options, paramDefs, 'twist');

      // ── Motion param ───────────────────────────────────────────────────────
      // Host (use-gpu-canvas) already ran resolveModulatedParams, so anglePhase
      // holds the per-frame value. Shader contains no time math.
      const anglePhase = getParam(options, paramDefs, 'anglePhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_armCount: armCount, // granularity folded here
        u_twist: twist,
        u_anglePhase: anglePhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (anglePhase=0) must
  // match the GPU u_modActive==0.0 branch pixel-for-pixel: same centering,
  // same scale, same banding, same floor() bucketing.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Apply it the same way as buildUniforms: higher granularity → more arms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const armCount = getParam(options, paramDefs, 'armCount') * granularity;
    const twist = getParam(options, paramDefs, 'twist');

    // Motion param: read straight from params (default 0). When a modulation
    // is active the host pre-pass has already resolved this to the per-frame
    // value before generate() is called. At anglePhase=0: static output.
    const anglePhase = getParam(options, paramDefs, 'anglePhase');

    // Pre-parse palette colors.
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Match the shader: center, normalize by smaller half-dimension.
    const cx = width * 0.5;
    const cy = height * 0.5;
    const scale = 0.5 * Math.min(width, height);
    const armsOverTwoPi = armCount / TWO_PI;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = (x - cx) / scale;
        const py = (y - cy) / scale;

        // Cartesian -> polar (matches GLSL toPolar / atan(y, x)).
        const r = Math.hypot(px, py);
        const theta = Math.atan2(py, px);
        const rr = Math.max(r, 1e-4); // guard log(0)

        const band =
          (theta + anglePhase + twist * Math.log(rr)) * armsOverTwoPi;

        // Hard-bucket: floor() ensures CPU and GPU static outputs match.
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % paletteSize) + paletteSize) % paletteSize;

        const [rC, gC, bC] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = rC;
        data[idx + 1] = gC;
        data[idx + 2] = bC;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
