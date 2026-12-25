/**
 * lava-blobs.ts — animated GLSL pattern: slow lava-lamp blobs.
 *
 * Few large soft metaball-like blobs with vertical buoyancy. Each blob slowly
 * rises (fract-wrapped for a seamless loop), sways sideways, and stretches /
 * merges into its neighbours via `smin`. A warm vertical gradient fills the
 * blob body so it reads as glowing wax. Distinct from `metaballs`: fewer,
 * larger, slower blobs whose bulk motion is vertical, plus a gradient fill
 * instead of flat per-blob colours.
 *
 * Motion comes from the modulatable `risePhase` param (default 0), driven by a
 * defaultModulations LFO over a ~4s seamless loop.
 *
 * Contract (docs/animated-glsl-pattern-authoring.md):
 *   - gpu module (programName === name), single-pass.
 *   - animatable + perfScore (tier 'high' — N-center field loop per pixel).
 *   - modulatable phase slider `risePhase` (default 0) + defaultModulations LFO.
 *   - B-type granularity slider, referenced in BOTH generate() and buildUniforms().
 *   - CPU generate() byte-matches the GPU u_modActive==0.0 static branch: same
 *     hash, same rise/sway math, same hard threshold, same gradient fill.
 *   - Non-empty at ~1280×600 AND 400×400.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'lava-blobs';
const LB_MAX_COUNT = 12;
const TWO_PI = 2 * Math.PI;

// GPU-parity hash: hash22 comes from the shared, audited _gpu-parity-hash
// module (JS port of lib/hash.glsl) so the CPU generate() centers land on the
// same pixels as the GPU static branch.

/** Fractional part matching GLSL fract(x) = x - floor(x). */
function fract(x: number): number {
  return x - Math.floor(x);
}

/** IQ quadratic polynomial smooth-min — JS twin of helpers2.glsl smin(). */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b * (1 - h) + a * h - k * h * (1 - h);
}

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of lava blobs. Few & large by design — the lava-lamp look needs only
  // a handful of fat globs (contrast with metaballs' busier field).
  {
    type: 'slider',
    key: 'count',
    label: 'Blob Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // Falloff radius per blob, in pixels (before granularity fold). Large radii
  // make the slow-merging wax globs.
  {
    type: 'slider',
    key: 'radius',
    label: 'Blob Size',
    min: 120,
    max: 360,
    step: 10,
    defaultValue: 220,
  },
  // smin blend width (field units) controlling how softly blobs fuse / stretch.
  {
    type: 'slider',
    key: 'blend',
    label: 'Merge Softness',
    min: 40,
    max: 320,
    step: 10,
    defaultValue: 160,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Vertical rise phase. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math — it
  // reads u_risePhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'risePhase',
    label: 'Rise Phase',
    min: -2,
    max: 2,
    step: 0.001,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Higher granularity →
  // smaller, denser blobs.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 sweeps risePhase over one full unit per 4s loop. Each
 * blob's vertical position is fract(ha.y + risePhase * riseSpeed) with an
 * integer riseSpeed, so every blob returns to its start at the loop boundary —
 * `loopable: true` holds and the rise reads as a slow continuous upward drift.
 * The integer rate guarantees the LFO itself returns to its start at the seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  risePhase: {
    paramKey: 'risePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full vertical recirculation per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — bg + warm vertical gradient between palette[1] & [4]
export const lavaBlobs: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lava Blobs',
  description: 'Slow lava-lamp blobs that rise, stretch, and merge — warm-gradient wax globs',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel loop over N centers with smin merge + inverse-distance
  // falloff. Fewer centers than metaballs, but the large radii and smin shaping
  // keep the per-pixel ALU in the same heavy band.
  perfScore: {
    reference: { isolated_p75_ms: 9.0, composite_4_p75_ms: 20.0 },
    tier: 'high',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./lava-blobs.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Read granularity and fold it the same way generate() does (lint checks
      // for a 'granularity' reference in this function body).
      const granularity = getParam(options, paramDefs, 'granularity');
      const count = getParam(options, paramDefs, 'count');
      const radius = getParam(options, paramDefs, 'radius');
      const blend = getParam(options, paramDefs, 'blend');
      // Motion: host already ran resolveModulatedParams, so risePhase holds the
      // per-frame value. Shader contains no time math.
      const risePhase = getParam(options, paramDefs, 'risePhase');

      // Uniform list — same order as the `uniform float …` block in the .frag.
      return {
        u_count: count,
        u_radius: radius / granularity, // higher granularity → smaller blobs
        u_blend: blend / granularity,
        u_risePhase: risePhase,
      };
    },
  },

  // ── CPU generate() ───────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (risePhase=0) matches
  // the GPU u_modActive==0.0 branch: same hash22, same rise/sway math, hard
  // threshold, same warm vertical gradient fill.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // Lint (zoom-must-be-honoured) scans this body for 'granularity'. Higher
    // granularity → smaller blobs (mirror of buildUniforms fold).
    const granularity = getParam(options, paramDefs, 'granularity');
    const count = Math.max(1, Math.min(LB_MAX_COUNT, Math.round(getParam(options, paramDefs, 'count'))));
    const radius = getParam(options, paramDefs, 'radius') / granularity;
    const blend = getParam(options, paramDefs, 'blend') / granularity;

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved it. At risePhase=0: static.
    const risePhase = getParam(options, paramDefs, 'risePhase');

    // CPU fallback renders the seed-independent layout (u_seed=0), matching the
    // GPU u_modActive==0.0 reference branch at u_seed=0 — same convention as
    // metaballs / flow-particles. At other slugs the GPU re-scatters centers
    // while the CPU stays put; that is the accepted CPU-fallback divergence.
    const seed = 0;
    const minDim = Math.min(width, height);

    // Precompute current blob centers (vertical buoyancy + sideways sway).
    const cx: number[] = [];
    const cy: number[] = [];
    for (let i = 0; i < count; i++) {
      const ha = hash22(i * 1.91 + seed * 53.1, i * 2.73 + seed * 97.7);
      const hb = hash22(i * 3.17 + seed * 19.3, i * 0.79 + seed * 211.9);

      const anchorX = (0.12 + ha[0] * 0.76) * width;

      const riseSpeed = Math.floor(hb[1] * 2.0) + 1.0;
      const vNorm = fract(ha[1] + risePhase * riseSpeed);
      const centerY = (-0.15 + vNorm * 1.3) * height;

      const sway = Math.sin(
        risePhase * (Math.floor(hb[0] * 2.0) + 1.0) * TWO_PI + hb[0] * TWO_PI,
      );
      const centerX = anchorX + sway * (0.04 + hb[0] * 0.04) * minDim;

      cx.push(centerX);
      cy.push(centerY);
    }

    // Warm vertical gradient endpoints (mirror of the shader: paletteRGB(1)/(4)).
    const lavaLo = hexToRgb(paletteAt(colorScheme, 1));
    const lavaHi = hexToRgb(paletteAt(colorScheme, 4));
    const bg = hexToRgb(paletteAt(colorScheme, 0));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const r2 = radius * radius; // loop-invariant — hoisted out of the per-pixel hot path
    const r2soft = r2 * 0.15;

    for (let y = 0; y < height; y++) {
      // Vertical gradient factor (matches GLSL t = fragCoord.y / res.y).
      const t = Math.max(0, Math.min(1, y / height));
      const lr = lavaLo[0] + (lavaHi[0] - lavaLo[0]) * t;
      const lg = lavaLo[1] + (lavaHi[1] - lavaLo[1]) * t;
      const lb = lavaLo[2] + (lavaHi[2] - lavaLo[2]) * t;

      for (let x = 0; x < width; x++) {
        let field = 0;
        let mergedDist = 1e9;

        for (let i = 0; i < count; i++) {
          const dx = x - cx[i];
          const dy = y - cy[i];
          const d2 = dx * dx + dy * dy;
          field += r2 / (d2 + r2soft);

          const d = Math.sqrt(d2);
          mergedDist = smin(mergedDist, d, blend);
        }

        const mergeBoost = radius / (mergedDist + radius);
        const value = field + mergeBoost;

        // Hard threshold (risePhase=0 static branch parity with GPU step(1.0,·)).
        const inside = value >= 1.0;

        const idx = (y * width + x) * 4;
        if (inside) {
          // mix(bg, lava, 1.0) = lava. Round to match GLSL→u8 conversion.
          data[idx] = Math.round(lr);
          data[idx + 1] = Math.round(lg);
          data[idx + 2] = Math.round(lb);
        } else {
          data[idx] = bg[0];
          data[idx + 1] = bg[1];
          data[idx + 2] = bg[2];
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
