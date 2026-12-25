/**
 * neon-rings.ts — animated GLSL pattern (pgen#2540)
 *
 * Crisp glowing concentric neon rings expanding outward from the canvas center
 * on a dark field. Thin bright bands with a soft glow falloff, cycling through
 * the palette colors as they grow. Motion comes from a modulatable phase param
 * (radiusPhase) — the shader uses fract(radius - phase) for a seamless
 * expanding loop. Distinct from `hamon` (soft water ripples) — here the rings
 * are sharp neon/light bands rather than gentle sinusoidal ripples.
 *
 * Demonstrates the full animated-pattern contract: CPU/GPU byte-match,
 * granularity honored, phase param + defaultModulations, u_modActive gate.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'neon-rings';

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Spacing between successive rings, in pixels (before granularity fold).
  // Smaller spacing → more rings packed toward the center.
  {
    type: 'slider',
    key: 'ringSpacing',
    label: 'Ring Spacing',
    min: 20,
    max: 200,
    step: 5,
    defaultValue: 70,
  },
  // Glow thickness — fraction of a ring period that lights up (0..1).
  // Lower = thinner, crisper neon bands; higher = fatter, softer glow.
  {
    type: 'slider',
    key: 'glowWidth',
    label: 'Glow Width',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase offset along the radial axis. Subtracted from the normalized radius
  // (fract(radius - radiusPhase)) so increasing phase pushes rings OUTWARD.
  // The host (use-gpu-canvas) pre-resolves modulation into this value before
  // calling buildUniforms / generate(); the shader contains NO time math.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'radiusPhase',
    label: 'Radius Phase',
    min: -7,
    max: 7,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Higher granularity → tighter ring spacing (more rings).
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Default modulation preset driving the radial expansion.
 *
 * A sawtooth LFO at rate=1 ramps radiusPhase over a full bipolar [-1, 1] sweep
 * per loop, so depth folds in as a total travel of 2×depth ring periods. Both
 * the ring geometry AND the per-ring color must repeat at the loop boundary:
 *
 *  - Geometry: fract(radius - radiusPhase) has period 1 in radiusPhase, so any
 *    integer total sweep loops seamlessly.
 *  - Color: the band color is paletteRGB((floor(r) mod 7) + 1) — 7 fg colors.
 *    A phase shift only returns the SAME color when it is an integer multiple
 *    of 7.
 *
 * depth=7 ⇒ total sweep 2×7 = 14 = 2 full color cycles (a multiple of both 1
 * and 7), so geometry and color both land exactly back on the start frame.
 * rate=1 guarantees the LFO returns to its start value at the loop boundary
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  radiusPhase: {
    paramKey: 'radiusPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [7], // sweep 14 ring periods = 2 full 7-color cycles → seamless
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — rings cycle through palette[0..7] as they grow.
export const neonRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Neon Rings',
  description:
    'Crisp glowing rings rippling outward from the center across a dark field, like neon ripples on a pond',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': pure per-pixel radial arithmetic, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./neon-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: Do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().

      // Read and fold granularity — lint checks 'granularity' appears here.
      // Higher granularity → tighter ring spacing (more rings).
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringSpacing = getParam(options, paramDefs, 'ringSpacing');
      const glowWidth = getParam(options, paramDefs, 'glowWidth');

      // Motion param — host already ran resolveModulatedParams, so radiusPhase
      // holds the per-frame value. Shader contains no time math.
      const radiusPhase = getParam(options, paramDefs, 'radiusPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_ringSpacing: ringSpacing / granularity, // granularity folded here
        u_glowWidth: glowWidth,
        u_radiusPhase: radiusPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present: Node CLI / server-side PNG export /
  // no-WebGL2 fallback. The static output (radiusPhase=0) must match the GPU
  // u_modActive==0.0 branch pixel-for-pixel — both use the same hard floor()
  // ring index and the same crisp band falloff.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Higher granularity → tighter ring spacing.
    const granularity = getParam(options, paramDefs, 'granularity');
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / granularity;
    const glowWidth = getParam(options, paramDefs, 'glowWidth');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    // At radiusPhase=0: static output matching the GPU u_modActive==0.0 branch.
    const radiusPhase = getParam(options, paramDefs, 'radiusPhase');

    // Pre-parse palette colors (8 = bg + 7 fg).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Ring center = canvas center.
    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Radial distance from center, expressed in ring periods.
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // Position along the radial axis, in ring units. Subtracting radiusPhase
        // makes increasing phase push rings outward.
        const r = dist / ringSpacing - radiusPhase;

        // Hard-bucket the ring index with floor() so CPU and GPU static outputs
        // match. The GPU u_modActive==0.0 branch uses the same floor() index.
        const ringIndexRaw = Math.floor(r);
        // Cyclic palette wrap through the 7 fg colors (indices 1..7).
        const fgCount = paletteSize - 1;
        const bucket = ((ringIndexRaw % fgCount) + fgCount) % fgCount;
        const [fr, fg, fb] = colors[bucket + 1];

        // Crisp neon band: glow lives near the ring boundary (fract near 0/1).
        // Distance to the nearest ring edge in [0, 0.5].
        const f = r - ringIndexRaw; // fract(r) in [0,1)
        const edge = Math.min(f, 1 - f); // 0 at the band line, 0.5 at midpoint
        // Intensity falls off sharply outside the glow half-width. smoothstep:
        // 1 at the band center, 0 beyond glowWidth/2.
        const hw = glowWidth / 2;
        let t = edge / hw; // 0 at band, 1 at glow edge
        if (t > 1) t = 1;
        // smoothstep-style ease (1 - 3t²+2t³ gives a soft glow falloff).
        const intensity = 1 - (t * t * (3 - 2 * t));

        const rr = Math.round(bgR + (fr - bgR) * intensity);
        const gg = Math.round(bgG + (fg - bgG) * intensity);
        const bb = Math.round(bgB + (fb - bgB) * intensity);

        const idx = (y * width + x) * 4;
        data[idx] = rr;
        data[idx + 1] = gg;
        data[idx + 2] = bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
