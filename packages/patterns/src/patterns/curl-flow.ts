/**
 * curl-flow — divergence-free curl-noise flow field (painterly streaks).
 *
 * GLSL Animated Patterns epic pgen#2522, sub pgen#2527.
 *
 * A divergence-free curl-noise field (curlNoise from helpers2 on the GPU side,
 * mirrored in JS here) visualized as flowing painterly streaks/filaments: a
 * sample coordinate is advected along the field for a few steps and the net
 * flow direction picks a palette color by angle; flow speed modulates
 * brightness. Motion comes from the modulatable `flowPhase` param, which offsets
 * the curl-noise sampling domain so the streaks flow. No in-shader time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'curl-flow';

const TWO_PI = 6.28318530717958647692;
const ADVECT_STEPS = 6;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Spatial frequency of the curl-noise field (cells across the canvas) before
  // the granularity fold. Higher → finer filaments.
  {
    type: 'slider',
    key: 'flowScale',
    label: 'Flow Scale',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  // Advection step length in field-space units. Larger → longer, smoother streaks.
  {
    type: 'slider',
    key: 'stepLen',
    label: 'Streak Length',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Offsets the curl-noise sampling domain so the field — and thus the streaks —
  // flow. Host pre-resolves modulation into this value before buildUniforms /
  // generate(). The shader contains NO time math — it just reads u_flowPhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern granularity control (former global "zoom"). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 gently sweeps flowPhase over one full cycle per 4s loop,
 * sliding the curl-noise domain back and forth so the filaments drift. `rate: 1`
 * (integer) guarantees the LFO returns to its start value at the loop boundary,
 * satisfying `loopable: true`. depth = 2π covers a full sine period.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// CPU twins of the helpers2 valueNoise / curlNoise (mirror the GLSL math)
// ─────────────────────────────────────────────────────────────────────────────

// hash21 comes from the shared, audited CPU port of the GPU hash
// (packages/sdk/src/glsl/lib/hash.glsl via _gpu-parity-hash). Mirroring
// the *exact* GPU hash (rather than a sin-based stand-in) is what makes the CPU
// generate() static output match the GPU u_modActive==0.0 branch (authoring
// guide §6 byte-match rule). The lattice corner coords are small exact integers,
// so float32 reinterpretation matches the GPU's highp floatBitsToUint bit-for-bit.

/** Bilinear value noise with quintic fade — mirrors helpers2 valueNoise. */
function valueNoise(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash21(ix, iy);
  const b = hash21(ix + 1, iy);
  const c = hash21(ix, iy + 1);
  const d = hash21(ix + 1, iy + 1);
  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

/** Divergence-free 2D curl of the value-noise potential — mirrors curlNoise. */
function curlNoise(px: number, py: number): [number, number] {
  const eps = 0.001;
  const n1 = valueNoise(px, py + eps);
  const n2 = valueNoise(px, py - eps);
  const n3 = valueNoise(px + eps, py);
  const n4 = valueNoise(px - eps, py);
  const dphiDy = (n1 - n2) / (2 * eps);
  const dphiDx = (n3 - n4) / (2 * eps);
  return [dphiDy, -dphiDx];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — filaments cycle through palette[0..7] by flow angle
export const curlFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Curl Flow',
  description:
    'Soft painterly streaks swirling along smooth invisible currents, curling and braiding around each other like marbled paper or ink stirred into flowing water',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': a short advection loop (6 steps) each doing 4 valueNoise
  // taps for the curl — moderate per-pixel ALU, no fbm/voronoi.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./curl-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: Do NOT call randomizeDefaults() — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().

      // Granularity folds into the field frequency: higher granularity → finer
      // filaments (more cells across the canvas).
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowScale = getParam(options, paramDefs, 'flowScale');
      const stepLen = getParam(options, paramDefs, 'stepLen');

      // Host already ran resolveModulatedParams, so flowPhase holds the
      // per-frame value. Shader contains no time math.
      const flowPhase = getParam(options, paramDefs, 'flowPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_flowScale: flowScale * granularity, // granularity folded here
        u_baseFlowScale: flowScale, // pre-granularity scale, for center anchor
        u_stepLen: stepLen,
        u_flowPhase: flowPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (flowPhase=0) mirrors
  // the GPU u_modActive==0.0 branch: hard floor() bucketing of the flow angle.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity folds into the field frequency (same math as buildUniforms).
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseFlowScale = getParam(options, paramDefs, 'flowScale');
    const stepLen = getParam(options, paramDefs, 'stepLen');

    // Motion param: default 0 → static output. When a modulation is active the
    // host pre-pass has already resolved this to the per-frame value.
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    // Pre-parse palette colors.
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Phase domain offsets — mirror the .frag exactly. The field is seed-
    // independent on BOTH the CPU and GPU paths (the shader omits u_seed too),
    // so this static output is byte-matchable against the GPU u_modActive==0.0
    // branch — the iqint1/hash21/valueNoise twins above mirror helpers2.
    const phaseOffX = flowPhase;
    const phaseOffY = flowPhase * 0.5;

    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Field coord anchored about the canvas center so granularity scales the
        // curl field symmetrically (centeredCoord folds the (g−1)-shaped recenter
        // in the SAME float32 order as the .frag GPU idiom). At granularity=1 this
        // reduces to (x/minDim)*flowScale exactly (identity-at-1).
        const { wx: cwx, wy: cwy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseFlowScale,
          granularity,
        );

        // Advect along the curl field, accumulating net displacement.
        let px = cwx + phaseOffX;
        let py = cwy + phaseOffY;
        let accX = 0;
        let accY = 0;
        for (let i = 0; i < ADVECT_STEPS; i++) {
          const [vx, vy] = curlNoise(px, py);
          accX += vx;
          accY += vy;
          px += vx * stepLen;
          py += vy * stepLen;
        }

        const speed = Math.hypot(accX, accY) / ADVECT_STEPS;
        const angle = Math.atan2(accY, accX); // (-π, π]
        const aNorm = angle / TWO_PI + 0.5; // [0, 1)
        const bright = Math.max(0, Math.min(1, speed * 1.4));

        // Hard-bucket: floor() ensures CPU mirrors the GPU static branch.
        const f = aNorm * paletteSize;
        const bucketRaw = Math.floor(f);
        const bucket = ((bucketRaw % paletteSize) + paletteSize) % paletteSize;
        const [cr, cg, cb] = colors[bucket];

        // Shade by flow speed: blend toward bg where flow is slack.
        const w = 0.35 + 0.65 * bright;
        const r = Math.round(bgR + (cr - bgR) * w);
        const g = Math.round(bgG + (cg - bgG) * w);
        const b = Math.round(bgB + (cb - bgB) * w);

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
