/**
 * fbm-clouds — drifting soft cloud bands from domain-warped fbm
 *
 * GLSL Animated Patterns epic pgen#2522 — sub pgen#2528.
 *
 * Soft, low-contrast wispy cloud layers built from a SINGLE-stage domain-warped
 * fbm field, contrast-compressed toward the midtones and mapped onto a smooth
 * palette ramp. The look is a hazy gradient sky — deliberately distinct from the
 * existing `domain-warp` pattern (high-contrast, double-cascade warp with hard
 * palette buckets). Motion comes from a modulatable `driftPhase` param that
 * scrolls the fbm sample domain, so the clouds drift across the canvas.
 *
 * Full contract: docs/animated-glsl-pattern-authoring.md.
 *   - phase carrier:   driftPhase (modulatable, default 0)
 *   - granularity:     B-type granularityParam() (key 'granularity', default 1)
 *   - defaultModulations: sine LFO on driftPhase, rate=1 (~4s seamless loop)
 *   - CPU generate() mirrors the GPU u_modActive==0.0 static branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'fbm-clouds';

const PALETTE_LEN = 8;

// Drift vector — the diagonal direction the clouds slide along. Mirrored in the
// .frag (vec2(u_driftPhase * 0.6, u_driftPhase * 0.35)).
const DRIFT_X = 0.6;
const DRIFT_Y = 0.35;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Domain-warp strength — how far the first fbm displaces the cloud sample.
  // Kept gentle so the bands stay soft (single stage, unlike domain-warp).
  {
    type: 'slider',
    key: 'warpStrength',
    label: 'Warp Strength',
    min: 0.1,
    max: 2,
    step: 0.05,
    defaultValue: 0.7,
  },
  // FBM octave count — more octaves → finer wisp detail. Modulatable (like
  // domain-warp's octaves) and read as a float uniform, so the engine can sweep
  // it smoothly across integer boundaries (fbm() supports fractional octaves).
  {
    type: 'slider',
    key: 'octaves',
    label: 'Detail',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Drift phase — scrolls the fbm sample domain. Host pre-resolves modulation
  // into this value before buildUniforms / generate() run; the shader contains
  // NO time math. Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // { key:'granularity', granularity:true, min:0.2, max:5, step:0.05, default:1 }.
  // Higher granularity → finer cloud detail (larger cloud scale in noise space).
  // granularity:true marks the render-path oversample key and remains
  // seed-randomized like ordinary sliders.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Gentle drift. A sine LFO at rate=1 sweeps driftPhase over ±2π once per 4s
 * loop. Sine (not sawtooth) gives a soft ease-in/ease-out drift suited to lazy
 * clouds rather than a hard directional scroll. rate=1 is an integer, so the LFO
 * returns to its start value at the loop boundary → loopable:true is honored.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle of drift per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: ramp — density traverses a smooth palette[0..7] gradient.
export const fbmClouds: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'FBM Clouds',
  description: 'Soft, drifting bands of cloud blur into a hazy gradient sky, with billows that smear and swirl gently across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-stage domain warp = three fbm calls (5 octaves each)
  // of moderate per-pixel ALU.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./fbm-clouds.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — the dispatcher passes rand:()=>0.
      // Read every param via getParam().

      // Granularity — fold into cloud scale (lint checks 'granularity' appears
      // here). Higher granularity → finer cloud detail.
      const granularity = getParam(options, paramDefs, 'granularity');
      const cloudScale = 3.5 * granularity;

      const warpStrength = getParam(options, paramDefs, 'warpStrength');
      const octaves = getParam(options, paramDefs, 'octaves');

      // Motion param — host already ran resolveModulatedParams, so driftPhase
      // holds the per-frame value. Shader contains no time math.
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      // Uniform list — same order as `uniform float …` in fbm-clouds.frag.
      return {
        u_cloudScale: cloudScale,
        u_baseCloudScale: 3.5, // pre-granularity scale, for center anchor
        u_warpStrength: warpStrength,
        u_octaves: octaves,
        u_driftPhase: driftPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (driftPhase=0) mirrors
  // the GPU u_modActive==0.0 branch: identical single-stage warp + contrast
  // compression + smooth palette-ramp math.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme, rand } = options;

    // Granularity — lint (zoom-must-be-honoured) scans this body for it.
    const granularity = getParam(options, paramDefs, 'granularity');
    const BASE_CLOUD_SCALE = 3.5;
    const cloudScale = BASE_CLOUD_SCALE * granularity;
    // Granularity Root Point: anchor the cloudScale zoom about the canvas center
    // (identity at granularity=1). Normalized by height to match the shader.
    const gcx = width / 2;
    const gcy = height / 2;

    const warpStrength = getParam(options, paramDefs, 'warpStrength');
    const octaves = getParam(options, paramDefs, 'octaves');

    // Motion param — default 0 = static frame. When modulation is active the
    // host pre-pass has already resolved this to the per-frame value.
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    // Deterministic noise field from the seeded PRNG.
    const noise = createNoise2D(rand);

    // Pre-parse the 8-color palette.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_LEN; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Drift offset (mirrors the .frag).
    const driftX = driftPhase * DRIFT_X;
    const driftY = driftPhase * DRIFT_Y;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Aspect-stable sample point — divide by height like the shader, anchored
        // about the canvas center (≡ (x/height)*cloudScale at granularity=1).
        let px = ((x - gcx) / height) * cloudScale + (gcx / height) * BASE_CLOUD_SCALE + driftX;
        let py = ((y - gcy) / height) * cloudScale + (gcy / height) * BASE_CLOUD_SCALE + driftY;

        // Single-stage domain warp (mirrors fbm-clouds.frag).
        const wx = fbm(noise, px, py, octaves);
        const wy = fbm(noise, px + 3.7, py + 1.9, octaves);
        const warpedX = px + warpStrength * wx;
        const warpedY = py + warpStrength * wy;

        const density = fbm(noise, warpedX, warpedY, octaves);

        // [-1,1] → [0,1], contrast-compress toward midtone, ease.
        let t = Math.max(0, Math.min(1, (density + 1) * 0.5));
        t = 0.5 + (t - 0.5) * 0.55; // mix(0.5, t, 0.55)
        t = t * t * (3 - 2 * t); // smoothstep(0,1,t)

        // Smooth palette ramp — continuous mix between adjacent colors.
        const f = t * (PALETTE_LEN - 1);
        const baseF = Math.floor(f);
        const i0 = Math.max(0, Math.min(PALETTE_LEN - 1, baseF));
        const i1 = Math.max(0, Math.min(PALETTE_LEN - 1, i0 + 1));
        const frac = f - baseF;

        const c0 = colors[i0];
        const c1 = colors[i1];
        const r = c0[0] + (c1[0] - c0[0]) * frac;
        const g = c0[1] + (c1[1] - c0[1]) * frac;
        const b = c0[2] + (c1[2] - c0[2]) * frac;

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
