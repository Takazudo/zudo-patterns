/**
 * aurora.ts — animated GLSL pattern: shimmering aurora curtains
 *
 * Vertical aurora curtains: soft vertical bands of color (greens/blues/violets
 * sampled from the palette) whose intensity and horizontal position are
 * modulated by fbm, with a soft vertical falloff so they read as hanging light
 * curtains on a dark sky. Motion comes from a modulatable `shimmerPhase` param
 * that shimmers the curtains and drifts them horizontally.
 *
 * Contract: animated GPU pattern per
 *   docs/animated-glsl-pattern-authoring.md
 *
 * - phase carrier: `shimmerPhase` (modulatable, default 0)
 * - B-type granularity slider (`granularity`, granularity:true, default 1)
 * - defaultModulations: sine LFO on shimmerPhase, rate=1 → ~4s seamless loop
 * - CPU generate() required (Node CLI / no-WebGL2 fallback + static reference)
 * - NO time math in the shader — it reads host-resolved u_shimmerPhase
 * - u_modActive==0.0 static branch byte-matches the CPU generate() bucketing;
 *   u_modActive==1.0 may mix() for smoother animation.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'aurora';

const TWO_PI = Math.PI * 2;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of curtain bands across the canvas width (before granularity fold).
  {
    type: 'slider',
    key: 'curtainCount',
    label: 'Curtain Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // How far fbm warps each curtain horizontally, in band-widths.
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Vertical falloff softness — higher = curtains fade out lower (hang longer).
  {
    type: 'slider',
    key: 'falloff',
    label: 'Falloff',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.4,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Shimmer phase in radians. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(); the shader contains NO time math.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Higher granularity → more, narrower curtains + finer fbm detail. Excluded
  // from rand() consumption so adding it preserves per-seed byte-identity.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1, depth=2π sweeps shimmerPhase through one full sine
 * period per 4s loop. Integer rate guarantees the value returns to its start
 * at the loop boundary (loopable:true). In the shader/CPU formula shimmerPhase
 * both shimmers the per-curtain intensity and drifts the curtains horizontally.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared curtain math (mirrored in aurora.frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Greens / blues / violets pulled from the foreground palette (indices 1..7).
 * Curtains cycle through these so the aurora reads as the classic green→blue→
 * violet band. Index 0 is the dark-sky background.
 */
const CURTAIN_INDICES = [5, 6, 3, 2, 4, 1, 7];

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — dark-sky bg (palette[0]) + curtains from fg pool
export const aurora: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Aurora',
  description: 'Shimmering vertical aurora curtains drifting over a dark sky — fbm-warped light bands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': multi-octave fbm sampled per pixel + soft compositing.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./aurora.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const curtainCount = getParam(options, paramDefs, 'curtainCount');
      const waviness = getParam(options, paramDefs, 'waviness');
      const falloff = getParam(options, paramDefs, 'falloff');
      // Host already ran resolveModulatedParams — shimmerPhase is per-frame.
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_curtainCount: curtainCount * granularity, // granularity folded here
        u_baseCurtainCount: curtainCount, // pre-granularity count, center anchor
        u_waviness: waviness,
        u_falloff: falloff,
        u_shimmerPhase: shimmerPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. Static output (shimmerPhase=0) matches
  // the GPU u_modActive==0.0 branch in structure (fbm differs across backends —
  // documented DELTA — but the bucketing strategy is identical).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;

    // Granularity: more + narrower curtains and finer fbm at higher values.
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCurtainCount = getParam(options, paramDefs, 'curtainCount');
    const curtainCount = baseCurtainCount * granularity;
    const waviness = getParam(options, paramDefs, 'waviness');
    const falloff = getParam(options, paramDefs, 'falloff');

    // Motion param (default 0). When a modulation is active the host pre-pass
    // has already resolved this to the per-frame value. At shimmerPhase=0:
    // static output.
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');

    // Deterministic noise field from the seed-derived PRNG.
    const noise = createNoise2D(rand);

    // Palette: bg + curtain colors.
    const [bgR, bgG, bgB] = hexToRgb(paletteAt(colorScheme, 0));
    const curtainColors: [number, number, number][] = CURTAIN_INDICES.map((i) =>
      hexToRgb(paletteAt(colorScheme, i)),
    );
    const nCurtains = curtainColors.length;

    // Horizontal drift from shimmer (in band-widths) + a shimmer intensity term.
    const drift = Math.sin(shimmerPhase) * 0.5;
    const shimmer = shimmerPhase; // fed into fbm sample below

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // v: 0 at top, 1 at bottom. Curtains hang from the top → top-anchored.
      const v = y / Math.max(1, height - 1);
      // Soft vertical falloff: bright near the top, fading toward the bottom.
      const vfall = Math.pow(Math.max(0, 1 - v), falloff);

      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1); // 0..1 across width

        // Band coordinate across the curtains, anchored about the horizontal
        // canvas center (Granularity Root Point) so adding curtains grows them
        // symmetrically about center rather than from the left edge. At
        // granularity=1 (curtainCount === baseCurtainCount) this reduces to
        // u * curtainCount exactly.
        const band = (u - 0.5) * curtainCount + 0.5 * baseCurtainCount;

        // fbm warps the band horizontally (curtains wiggle) and is animated by
        // the shimmer term. Sample in band/height space for aspect-stable wiggle.
        const warp =
          fbm(noise, band * 0.6 + drift, v * 1.5 + shimmer * 0.15, 5) * waviness;
        const wband = band + warp + drift;

        // Which curtain this pixel belongs to (cyclic through curtain colors).
        const bucketRaw = Math.floor(wband);
        const bucket = ((bucketRaw % nCurtains) + nCurtains) % nCurtains;

        // Intensity: brightest at the curtain centre, dim at edges, shimmered.
        const within = wband - bucketRaw; // 0..1 within the band
        const edge = Math.sin(within * Math.PI); // 0 at edges, 1 at centre
        const shimmerMod = 0.65 + 0.35 * Math.sin(shimmer + bucketRaw * 1.7);
        let intensity = edge * vfall * shimmerMod;
        intensity = Math.max(0, Math.min(1, intensity));

        const [cr, cg, cb] = curtainColors[bucket];
        const r = Math.round(bgR + (cr - bgR) * intensity);
        const g = Math.round(bgG + (cg - bgG) * intensity);
        const b = Math.round(bgB + (cb - bgB) * intensity);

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
