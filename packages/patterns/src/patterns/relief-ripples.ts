/**
 * relief-ripples.ts — concentric water ripples as a shaded heightfield (animated)
 *
 * GLSL Animated Patterns epic pgen#2522 / batch 33 (relief heightfields), sub pgen#2642.
 *
 * Height field h(x,y) = sin(dist*freq - ripplePhase) defines concentric water
 * rings emanating from the canvas center. A surface normal is computed by
 * central finite differences and shaded with a fixed light (Lambert diffuse +
 * a little specular). The palette tints the surface by height. Motion comes
 * from the modulatable `ripplePhase` param — the rings travel outward. The
 * shader contains NO time math; ripplePhase is host-resolved per frame.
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

const PATTERN_NAME = 'relief-ripples';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase of the radial ripple. Host pre-resolves modulation into this value
  // before buildUniforms / generate() run. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural, no motion case).
  // These twins do not call randomizeDefaults, so the draw count is naturally
  // zero — seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Ring frequency in cycles across the short edge. Default 14 ≡ old BASE_FREQ.
  // Folded with granularity into the ring frequency (u_freq = rippleFreq * g).
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 2,
    max: 40,
    step: 0.5,
    defaultValue: 14,
  },
  // Specular highlight strength on the wave crests. Default 0.35 ≡ old constant.
  {
    type: 'slider',
    key: 'specStrength',
    label: 'Specular Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob. Default 1 ⇒ byte-identical to pre-refactor output.
  // Folded into the ring frequency (higher granularity → tighter rings).
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sine LFO at rate=1 sweeps ripplePhase over [-2π, +2π] (depth 2π) per loop.
 * Because the field is 2π-periodic in ripplePhase and rate is an integer, the
 * phase returns to its start value at the loop boundary (seamless seam). Sine
 * gives the gentle in/out breathing of water rings.
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared heightfield + shading math (must mirror relief-ripples.frag)
// ─────────────────────────────────────────────────────────────────────────────

/** Scalar height at normalized coord n (short edge = 1 unit, origin center). */
function heightAt(nx: number, ny: number, freq: number, phase: number): number {
  const r = Math.sqrt(nx * nx + ny * ny);
  return Math.sin(r * freq - phase);
}

// Finite-difference epsilon in normalized units. Small but > pixel jitter.
const EPS = 0.004;

// Fixed light direction (normalized) and shading constants — identical CPU/GPU.
const LX = 0.45,
  LY = 0.5,
  LZ = 0.74; // ~normalized

/**
 * Shade the heightfield at (nx, ny): returns { lit, height } where `lit` is the
 * diffuse+specular intensity in [0, ~1.4] and `height` is the raw h for tinting.
 * Mirrors the GLSL shade() term-for-term.
 */
function shade(
  nx: number,
  ny: number,
  freq: number,
  phase: number,
  specStrength: number,
): { lit: number; h: number } {
  const hL = heightAt(nx - EPS, ny, freq, phase);
  const hR = heightAt(nx + EPS, ny, freq, phase);
  const hD = heightAt(nx, ny - EPS, freq, phase);
  const hU = heightAt(nx, ny + EPS, freq, phase);
  // N = normalize(vec3(h(x-eps)-h(x+eps), h(y-eps)-h(y+eps), 2*eps))
  let nX = hL - hR;
  let nY = hD - hU;
  let nZ = 2 * EPS;
  const len = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1;
  nX /= len;
  nY /= len;
  nZ /= len;
  const diff = Math.max(0, nX * LX + nY * LY + nZ * LZ);
  // Blinn-ish specular: reflect about normal, use nz-biased halfway approx.
  const spec = Math.pow(Math.max(0, nZ), 24) * specStrength;
  return { lit: diff + spec, h: heightAt(nx, ny, freq, phase) };
}

// scheme-mode: indexed — height buckets through palette[0..7], shaded by light.
export const reliefRipples: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Ripples',
  description:
    'Concentric water ripples as a shaded heightfield — rings travel outward',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 5 sin() height samples + a normalize per pixel, no fbm/loops.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./relief-ripples.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
      const specStrength = getParam(options, paramDefs, 'specStrength');
      return {
        u_freq: rippleFreq * granularity, // rippleFreq + granularity folded here
        u_ripplePhase: ripplePhase, // already-resolved phase
        u_specStrength: specStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
    const freq = rippleFreq * granularity;
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const specStrength = getParam(options, paramDefs, 'specStrength');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;
        const { lit, h } = shade(nx, ny, freq, ripplePhase, specStrength);

        // Tint: pick a palette bucket by height (h ∈ [-1,1] → [0,1]), then
        // scale by the diffuse+specular light. Hard floor() bucket for parity.
        const t = (h + 1) / 2;
        const bucket = Math.min(
          PALETTE_SIZE - 1,
          Math.max(0, Math.floor(t * PALETTE_SIZE)),
        );
        const shadeMul = Math.min(1, lit);
        const [r, g, b] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(r * shadeMul);
        data[idx + 1] = Math.round(g * shadeMul);
        data[idx + 2] = Math.round(b * shadeMul);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
