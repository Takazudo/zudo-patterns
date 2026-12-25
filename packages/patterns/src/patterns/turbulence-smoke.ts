/**
 * turbulence-smoke — rising wispy smoke plumes (ridged turbulent fbm).
 *
 * GLSL Animated Patterns epic pgen#2522, Wave 2 / sub pgen#2530.
 *
 * Wispy smoke columns built from ridged turbulence (sum of abs()-folded simplex
 * octaves — sharp creases instead of smooth lobes) sampled in a y-stretched
 * domain so the structures read as vertical, rising plumes. An upward density
 * bias makes smoke dense near the base and thin toward the top. The modulatable
 * `scrollPhase` param scrolls the sampling field upward (subtracted from y) so
 * the smoke rises and evolves, driven by a ~4s sawtooth LFO `defaultModulations`
 * preset.
 *
 * CPU generate() is the deterministic fallback / static reference. At
 * scrollPhase=0 it produces the static frame; the GPU u_modActive==0.0 branch
 * uses the same hard floor() palette bucketing (byte-stable per §6 — exact
 * cross-backend pixel-equality is not guaranteed because the GPU simplex hash
 * differs from the CPU gradient table, but the bucketing strategy matches).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, createNoise2D, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'turbulence-smoke';

/** Octave loop bound — keep in sync with TS_MAX_OCTAVES in turbulence-smoke.frag. */
const GPU_FBM_MAX_OCTAVES = 16;

/** Base spatial frequency of the turbulence field (before granularity fold). */
const BASE_NOISE_SCALE = 0.006;

const PALETTE_SIZE = 8;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Octave count for the ridged turbulence. More octaves → finer wisps.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Vertical stretch of the sampling domain — > 1 elongates structures into
  // rising columns.
  {
    type: 'slider',
    key: 'verticalStretch',
    label: 'Vertical Stretch',
    min: 1,
    max: 5,
    step: 0.1,
    defaultValue: 2.6,
  },
  // Strength of the upward density bias (how strongly smoke thins with height).
  {
    type: 'slider',
    key: 'riseBias',
    label: 'Rise Bias',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Upward scroll phase in pixels. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(). Subtracted from the y sample
  // coord so the field scrolls upward (smoke rises). The shader contains NO
  // time math — it just reads u_scrollPhase. Default MUST be 0 (neutral =
  // static output, Convention 2).
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -600,
    max: 600,
    step: 1,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor pgen#2095). granularity:true
  // excludes it from rand() consumption → adding it never perturbs per-seed
  // byte-identity. Higher granularity → finer, more numerous wisps (multiplies
  // the noise scale).
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sawtooth LFO at rate=1 sweeps scrollPhase linearly upward over one loop
 * period, scrolling the turbulence field so the smoke continuously rises. The
 * sawtooth is bipolar [-1, 1]; with depth=300 the field sweeps 600px of vertical
 * travel per 4s loop. `rate: 1` guarantees the LFO returns to its start value at
 * the loop boundary, satisfying `loopable: true` (the noise field has no
 * intrinsic vertical period, but a full sawtooth cycle returns scrollPhase to
 * its starting value so the seam is continuous).
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [300], // one full upward scroll per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Ridged turbulence (CPU twin of ridgedTurbulence() in turbulence-smoke.frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sum of abs()-folded simplex octaves, normalized to ~[0,1]. abs() folds each
 * octave so zero-crossings become sharp valleys → the creased, wispy smoke look.
 * Mirrors the GLSL ridgedTurbulence() (gain 0.5, lacunarity 2.0).
 */
function ridgedTurbulence(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves: number,
): number {
  let value = 0;
  let amplitude = 1;
  let frequency = 1;
  let maxAmplitude = 0;
  const n = Math.floor(octaves);
  for (let i = 0; i < n; i++) {
    value += Math.abs(noise(x * frequency, y * frequency)) * amplitude;
    maxAmplitude += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return maxAmplitude > 0 ? value / maxAmplitude : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — density maps onto palette[0] (dark base) → palette[7]
// (light wisps).
export const turbulenceSmoke: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Turbulence Smoke',
  description: 'Wispy plumes of smoke rising and curling upward in soft, sharp-edged tendrils that drift and billow across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': ridged fbm (3–8 octaves) of simplex noise per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./turbulence-smoke.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0 which
      // would land every slider at its min. Use getParam().

      // ── Granularity ──────────────────────────────────────────────────────────
      // Higher granularity → finer wisps (multiplies the noise scale). Lint
      // checks that 'granularity' appears in this function body.
      const granularity = getParam(options, paramDefs, 'granularity');
      const noiseScale = BASE_NOISE_SCALE * granularity;

      const octaves = Math.max(
        1,
        Math.min(GPU_FBM_MAX_OCTAVES, Math.floor(getParam(options, paramDefs, 'octaves'))),
      );
      const verticalStretch = getParam(options, paramDefs, 'verticalStretch');
      const riseBias = getParam(options, paramDefs, 'riseBias');

      // ── Motion param ─────────────────────────────────────────────────────────
      // Host (use-gpu-canvas) already ran resolveModulatedParams, so scrollPhase
      // holds the per-frame value. Shader contains no time math.
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_noiseScale: noiseScale,
        u_baseNoiseScale: BASE_NOISE_SCALE, // pre-granularity scale, center anchor
        u_octaves: octaves,
        u_verticalStretch: verticalStretch,
        u_riseBias: riseBias,
        u_scrollPhase: scrollPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present: Node CLI / server-side PNG export /
  // no-WebGL2 fallback. The static output (scrollPhase=0) is the reference for
  // the GPU u_modActive==0.0 branch (same hard floor() bucketing).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;

    // Seed the noise field from rand so the same slug renders the same smoke.
    const noise = createNoise2D(rand);

    // ── Granularity ────────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Higher granularity → finer wisps (multiplies the noise scale), mirroring
    // buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = BASE_NOISE_SCALE * granularity;
    // Granularity Root Point: anchor the noiseScale zoom about the canvas center
    // (identity at granularity=1, where noiseScale === BASE_NOISE_SCALE). Mirrors
    // the GPU idiom. Effective y scale also carries verticalStretch (folded below).
    const gcx = width / 2;
    const gcy = height / 2;

    // Clamp octaves identically to buildUniforms so the CPU and GPU sample the
    // same number of octaves (the slider range is 3–8, but a modulated value
    // could land out of [1, GPU_FBM_MAX_OCTAVES]).
    const octaves = Math.max(
      1,
      Math.min(GPU_FBM_MAX_OCTAVES, Math.floor(getParam(options, paramDefs, 'octaves'))),
    );
    const verticalStretch = getParam(options, paramDefs, 'verticalStretch');
    const riseBias = Math.max(0, Math.min(1, getParam(options, paramDefs, 'riseBias')));

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    // At scrollPhase=0: static output.
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

    // Pre-parse palette colors (palette[0] dark base → palette[7] light wisps).
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Normalized vertical position in [0,1]. node-canvas getImageData has its
      // origin at the TOP-left, so row 0 is the top of the canvas. To match the
      // GPU (origin bottom-left, smoke dense at the bottom), flip: bottom rows
      // (large y) are the dense base.
      const heightFrac = 1 - y / height;

      // Sampling coordinate. Stretch y so turbulence elongates into columns, and
      // scroll upward by subtracting scrollPhase from y. Per-slug decorrelation
      // comes from the seeded noise instance (createNoise2D(rand)); CPU/GPU noise
      // hashes differ, so exact cross-backend pixel parity is not expected.
      // Center-anchored y sample (≡ (y − scrollPhase)*noiseScale*verticalStretch
      // at granularity=1). The recenter uses the y-axis effective scale.
      const sy =
        (y - gcy - scrollPhase) * noiseScale * verticalStretch +
        gcy * BASE_NOISE_SCALE * verticalStretch;

      for (let x = 0; x < width; x++) {
        // Center-anchored x sample (≡ x*noiseScale at granularity=1).
        const sx = (x - gcx) * noiseScale + gcx * BASE_NOISE_SCALE;

        const turb = ridgedTurbulence(noise, sx, sy, octaves);

        // Upward density bias: dense at the base, thin toward the top. Mirrors
        // the GPU's `turb * mix(1.0, 1.0 - heightFrac, riseBias)` exactly.
        // heightFrac→0 at the bottom (dense) and →1 at the top (thinned).
        const density = turb * (1 - heightFrac * riseBias);

        // Map density [0,1] onto the palette with hard floor() bucketing — the
        // GPU u_modActive==0.0 branch uses the same strategy.
        const f = Math.max(0, Math.min(0.999999, density)) * PALETTE_SIZE;
        const bucket = Math.max(0, Math.min(PALETTE_SIZE - 1, Math.floor(f)));

        const [r, g, b] = colors[bucket];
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
