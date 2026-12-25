/**
 * phyllotaxis.ts — animated GLSL golden-angle dot spiral (pgen#2542)
 *
 * Fermat / golden-angle phyllotactic dot packing (sunflower-seed spiral):
 * seeds sit at r = c*sqrt(i), theta = i*137.5° + phase, colored by ring index.
 * Rendered as a nearest-seed field — for every pixel, find the closest
 * phyllotaxis seed and paint its dot / cell.
 *
 * Upgrades the former CPU-only phyllotaxis pattern (same registry slot) into
 * the animated GPU pattern for the GLSL Animated Patterns epic (pgen#2522). Motion
 * comes from the modulatable `indexPhase` param: it advances the golden-angle
 * offset so the spiral rotates and seeds drift. The shader contains NO time
 * math — it reads the host-resolved u_indexPhase uniform.
 *
 * Contract: animated-glsl-pattern-authoring.md. CPU generate() and the GPU
 * u_modActive==0.0 static branch use the same nearest-seed bucketing, so the
 * static frame matches. Granularity folds into the spiral spacing constant in
 * BOTH generate() and buildUniforms().
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'phyllotaxis';

// Golden angle in radians (137.50776°) — the irrational divergence angle that
// produces the densest, gap-free phyllotactic packing.
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

// Number of seeds in the spiral. Bounded (≤256) so the per-pixel nearest-seed
// loop stays affordable on the GPU. Mirrored as SEED_COUNT in the .frag.
const SEED_COUNT = 256;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Spiral spacing constant `c` in r = c*sqrt(i), as a fraction of min(w,h).
  // Larger → seeds spread out, fewer fit on-canvas; smaller → tighter packing.
  {
    type: 'slider',
    key: 'spacing',
    label: 'Spacing',
    min: 0.01,
    max: 0.08,
    step: 0.005,
    defaultValue: 0.03,
  },
  // Dot radius as a fraction of the local seed half-spacing. Controls how much
  // of each cell the dot fills before falling off to the background.
  {
    type: 'slider',
    key: 'dotScale',
    label: 'Dot Scale',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase added to every seed's golden-angle term: theta = i*GOLDEN_ANGLE +
  // indexPhase. Advancing it rotates the whole spiral and makes seeds drift
  // along their arcs. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'indexPhase',
    label: 'Index Phase',
    min: -6.2831853,
    max: 6.2831853,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Folds into the spiral spacing constant: higher granularity → tighter
  // packing (more rings visible). granularity:true marks the render-path
  // oversample key; it is still seed-randomized like any ordinary slider.
  // Default 1 = neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps indexPhase over one full 2π cycle per 4s loop,
 * rotating the spiral and drifting the seeds. Integer rate guarantees the LFO
 * returns to its start value at the loop boundary → seamless (loopable:true).
 * Depth 2π = one complete golden-angle revolution of the phase term.
 */
const defaultModulations: Record<string, ParamModulation> = {
  indexPhase: {
    paramKey: 'indexPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full golden-angle revolution per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared seed-field math (mirrors the GPU nearest-seed loop)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Precompute the pixel-space position of every phyllotaxis seed.
 *
 * Seeds are laid out centered on the canvas:
 *   r_i     = spacingPx * sqrt(i)
 *   theta_i = i * GOLDEN_ANGLE + indexPhase
 *   seed_i  = center + (r_i * cos(theta_i), r_i * sin(theta_i))
 *
 * Returned as flat [x0, y0, x1, y1, …] so the per-pixel loop can scan them
 * without re-deriving trig for every pixel (the positions are pixel-
 * independent). Mirrors the GPU nearest-seed loop.
 */
function computeSeedPositions(
  cx: number,
  cy: number,
  spacingPx: number,
  indexPhase: number,
): Float64Array {
  const out = new Float64Array(SEED_COUNT * 2);
  for (let i = 0; i < SEED_COUNT; i++) {
    const r = spacingPx * Math.sqrt(i);
    const theta = i * GOLDEN_ANGLE + indexPhase;
    out[i * 2] = cx + r * Math.cos(theta);
    out[i * 2 + 1] = cy + r * Math.sin(theta);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — seeds cycle through palette[1..7] by ring index
export const phyllotaxis: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Phyllotaxis',
  description:
    'Seeds packed in interlocking sunflower-head spirals at the golden angle, slowly rotating and drifting',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': the per-pixel nearest-seed loop tests up to 256 seeds.
  perfScore: {
    reference: { isolated_p75_ms: 12.0, composite_4_p75_ms: 24.0 },
    tier: 'high',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./phyllotaxis.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0
      // which would land every slider at its min. Use getParam().

      // Granularity folded into spacing: higher granularity → tighter packing.
      // Lint checks that 'granularity' appears in this function body.
      const granularity = getParam(options, paramDefs, 'granularity');
      const spacing = getParam(options, paramDefs, 'spacing') / granularity;
      const dotScale = getParam(options, paramDefs, 'dotScale');

      // Host (use-gpu-canvas) already ran resolveModulatedParams, so indexPhase
      // holds the per-frame value. The shader contains no time math.
      const indexPhase = getParam(options, paramDefs, 'indexPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_spacing: spacing, // spiral spacing as a fraction of min(w,h)
        u_dotScale: dotScale, // dot radius as a fraction of local half-spacing
        u_indexPhase: indexPhase, // already-resolved golden-angle phase offset
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (indexPhase=0) uses
  // the same nearest-seed bucketing as the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity folded into spacing — mirrors buildUniforms. The lint rule
    // (zoom-must-be-honoured) scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacingFrac = getParam(options, paramDefs, 'spacing') / granularity;
    const dotScale = getParam(options, paramDefs, 'dotScale');

    // Motion param: read straight from params (default 0). When a modulation
    // is active the host pre-pass has already resolved this to the per-frame
    // value before generate() is called. At indexPhase=0: static output.
    const indexPhase = getParam(options, paramDefs, 'indexPhase');

    const minDim = Math.min(width, height);
    const spacingPx = spacingFrac * minDim;
    const cx = width / 2;
    const cy = height / 2;

    // Pre-parse palette colors (index 0 = bg, 1..7 = fg).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Dot radius: dotScale × the half-gap between adjacent spiral seeds
    // (≈ spacingPx*0.5 across the Fermat spiral). Mirrors the GPU formula.
    const dotRadius = dotScale * spacingPx * 0.5;
    const dotRadiusSq = dotRadius * dotRadius;

    // Seed positions are pixel-independent — compute them once, not per pixel.
    const seeds = computeSeedPositions(cx, cy, spacingPx, indexPhase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Nearest seed by squared distance (avoids 256 sqrt() calls/pixel).
        let bestIndex = 0;
        let bestDistSq = Infinity;
        for (let i = 0; i < SEED_COUNT; i++) {
          const dx = x - seeds[i * 2];
          const dy = y - seeds[i * 2 + 1];
          const dSq = dx * dx + dy * dy;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIndex = i;
          }
        }

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (bestDistSq <= dotRadiusSq) {
          // Color by ring index, cycling through the 7 foreground colors
          // (palette[1..7]) so the spiral arms read as colored bands.
          const colorIdx = (bestIndex % 7) + 1;
          [r, g, b] = colors[colorIdx];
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
