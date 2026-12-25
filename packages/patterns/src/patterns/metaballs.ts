/**
 * metaballs.ts — animated GLSL pattern: merging distance-field blobs.
 *
 * Classic metaballs. N centers scattered via a hash, each orbiting its anchor
 * by an angle advanced by the modulatable `orbitPhase` param. The scalar field
 * is the sum of inverse-distance falloffs from every center, softly merged so
 * neighbouring blobs bulge into one another (`smin` GPU-side). A threshold
 * carves bold filled blobs in palette colours over the background, which merge
 * and split as the centers orbit.
 *
 * Contract (docs/animated-glsl-pattern-authoring.md):
 *   - gpu module (programName === name), single-pass.
 *   - animatable + perfScore (tier 'high' — N-center field loop per pixel).
 *   - modulatable phase slider `orbitPhase` (default 0) + defaultModulations LFO.
 *   - B-type granularity slider, referenced in BOTH generate() and buildUniforms().
 *   - CPU generate() byte-matches the GPU u_modActive==0.0 static branch: same
 *     hash, same orbit math, same hard threshold.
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

const PATTERN_NAME = 'metaballs';
const PALETTE_SIZE = 8;
const MB_MAX_COUNT = 24;
const TWO_PI = 2 * Math.PI;

// GPU-parity hash: hash22 comes from the shared, audited _gpu-parity-hash
// module (JS port of lib/hash.glsl) so the CPU generate() centers land on the
// same pixels as the GPU static branch.

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of metaball centers. More centers → busier, more frequent merges.
  {
    type: 'slider',
    key: 'count',
    label: 'Blob Count',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  // Falloff radius per center, in pixels (before granularity fold). Fatter
  // blobs merge sooner.
  {
    type: 'slider',
    key: 'radius',
    label: 'Blob Size',
    min: 40,
    max: 220,
    step: 5,
    defaultValue: 120,
  },
  // smin blend width (field units) controlling how softly blobs fuse.
  {
    type: 'slider',
    key: 'blend',
    label: 'Merge Softness',
    min: 10,
    max: 200,
    step: 5,
    defaultValue: 80,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Global orbit phase in radians. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(). The shader contains NO time math
  // — it reads u_orbitPhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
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
 * Sawtooth LFO at rate=1 sweeps orbitPhase over one full 2π turn per 4s loop.
 * Because each center's orbit cycle count is an integer, every center returns
 * to its start position at the loop boundary, so `loopable: true` holds. The
 * integer rate guarantees the LFO itself returns to its start value at the seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full orbit per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — bg + per-blob colour picked from the fg pool
export const metaballs: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Metaballs',
  description: 'Bold liquid blobs that drift, stretch, and merge into one another like a lava lamp',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel loop over N centers (up to 18) with smin merge +
  // inverse-distance falloff — many-iteration field evaluation.
  perfScore: {
    reference: { isolated_p75_ms: 10.0, composite_4_p75_ms: 22.0 },
    tier: 'high',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./metaballs.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Read granularity and fold it the same way generate() does (lint checks
      // for a 'granularity' reference in this function body).
      const granularity = getParam(options, paramDefs, 'granularity');
      const count = getParam(options, paramDefs, 'count');
      const radius = getParam(options, paramDefs, 'radius');
      const blend = getParam(options, paramDefs, 'blend');
      // Motion: host already ran resolveModulatedParams, so orbitPhase holds the
      // per-frame value. Shader contains no time math.
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

      // Uniform list — same order as the `uniform float …` block in the .frag.
      return {
        u_count: count,
        u_radius: radius / granularity, // higher granularity → smaller blobs
        u_blend: blend / granularity,
        u_orbitPhase: orbitPhase,
      };
    },
  },

  // ── CPU generate() ───────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (orbitPhase=0) matches
  // the GPU u_modActive==0.0 branch: same hash22, same orbit math, hard threshold.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // Lint (zoom-must-be-honoured) scans this body for 'granularity'. Higher
    // granularity → smaller blobs (mirror of buildUniforms fold).
    const granularity = getParam(options, paramDefs, 'granularity');
    const count = Math.max(1, Math.min(MB_MAX_COUNT, Math.round(getParam(options, paramDefs, 'count'))));
    const radius = getParam(options, paramDefs, 'radius') / granularity;
    const blend = getParam(options, paramDefs, 'blend') / granularity;

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved it. At orbitPhase=0: static.
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

    // PatternOptions exposes only `rand` (a seeded PRNG), never the GPU's
    // per-slug `u_seed` float (= seedFloatFromName(slug), computed host-side in
    // use-gpu-canvas). The CPU fallback therefore cannot reconstruct an
    // arbitrary slug's layout — so, exactly like the reference GPU pattern
    // flow-particles (which uses a constant hashString(PATTERN_NAME) seed and
    // ignores u_seed CPU-side), we render a fixed seed-independent layout.
    // PARITY SCOPE: byte-identical to the GPU u_modActive==0.0 branch at
    // u_seed=0 (the node-canvas / static-export reference); at other slugs the
    // GPU re-scatters centers while the CPU stays put — an accepted divergence
    // of the CPU fallback, not a parity-contract violation at the reference.
    const seed = 0;
    const minDim = Math.min(width, height);

    // Precompute current center positions, falloff radius, and colour per center.
    const cx: number[] = [];
    const cy: number[] = [];
    const colorRGB: [number, number, number][] = [];
    for (let i = 0; i < count; i++) {
      const ha = hash22(i * 1.37 + seed * 71.3, i * 2.11 + seed * 113.7);
      const hb = hash22(i * 3.53 + seed * 17.9, i * 0.91 + seed * 251.1);

      const anchorX = (0.1 + ha[0] * 0.8) * width;
      const anchorY = (0.1 + ha[1] * 0.8) * height;

      const cycles = Math.floor(hb[1] * 3.0) + 1.0;
      const angle = orbitPhase * cycles + hb[0] * TWO_PI;
      const orbit = (0.06 + hb[0] * 0.1) * minDim;

      cx.push(anchorX + Math.cos(angle) * orbit);
      cy.push(anchorY + Math.sin(angle) * orbit);

      const ch = hash22(i * 5.21 + seed * 33.0, i * 9.73 + seed * 77.0)[0];
      let colorIdx = Math.floor(ch * (PALETTE_SIZE - 1)) + 1;
      colorIdx = Math.max(1, Math.min(PALETTE_SIZE - 1, colorIdx));
      colorRGB.push(hexToRgb(paletteAt(colorScheme, colorIdx)));
    }

    const bg = hexToRgb(paletteAt(colorScheme, 0));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const r2soft = radius * radius * 0.15;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let field = 0;
        let mergedDist = 1e9;
        let nearest = 1e9;
        let nearestIdx = 0;

        for (let i = 0; i < count; i++) {
          const dx = x - cx[i];
          const dy = y - cy[i];
          const d2 = dx * dx + dy * dy;
          field += (radius * radius) / (d2 + r2soft);

          const d = Math.sqrt(d2);
          mergedDist = smin(mergedDist, d, blend);
          if (d < nearest) {
            nearest = d;
            nearestIdx = i;
          }
        }

        const mergeBoost = radius / (mergedDist + radius);
        const value = field + mergeBoost;

        // Hard threshold (orbitPhase=0 static branch parity with GPU step(1.0,·)).
        const inside = value >= 1.0;
        const col = inside ? colorRGB[nearestIdx] : bg;

        const idx = (y * width + x) * 4;
        data[idx] = col[0];
        data[idx + 1] = col[1];
        data[idx + 2] = col[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

/** IQ quadratic polynomial smooth-min — JS twin of helpers2.glsl smin(). */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b * (1 - h) + a * h - k * h * (1 - h);
}
