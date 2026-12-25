/**
 * parallax-dots.ts — parallax depth-layer dot field (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646.
 *
 * Composites a small FIXED number of dot layers (LAYER_COUNT) back-to-front over
 * a dark background. Each layer sits at a different depth: nearer layers scroll
 * faster, draw larger dots, and are brighter; farther layers scroll slower, draw
 * smaller dots, and are dimmed by fog. The result is a parallax 3D dot field.
 * Motion comes from a modulatable `scroll` phase param — the shader contains NO
 * time math; `scroll` is host-resolved per frame.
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

const PATTERN_NAME = 'parallax-dots';

const PALETTE_SIZE = 8;

// Fixed number of depth layers composited back-to-front. CONSTANT bound — the
// shader unrolls the same count (GLSL loop bounds must be constant), so this
// stays a const and is NOT promoted to a uniform.
const LAYER_COUNT = 5;

// Base cell size (px) of the nearest layer's dot grid before granularity fold.
// Higher granularity → smaller cells → denser dots.
const BASE_CELL = 90.0;

// Dot radius (DOT_RADIUS_FRAC=0.32) and depth-spread falloff (0.75) are now the
// `dotRadius` / `depthSpread` structural sliders below (defaults reproduce the
// old constants).

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Scroll offset (px) applied to every layer, scaled per-layer by depth so
  // near layers move faster. Host resolves modulation into this before render.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'scroll',
    label: 'Scroll',
    min: -2000,
    max: 2000,
    step: 1,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws)
  // and NOT modulatable (structural, no motion case — `scroll` carries motion).
  // These twins do not call randomizeDefaults, so the draw count is naturally
  // zero; seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Dot radius as a fraction of cell size. Default 0.32 ≡ old DOT_RADIUS_FRAC.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Depth spread between nearest and farthest layer. Default 0.75 ≡ old
  // hardcoded falloff: farthest layer depth = 1 - depthSpread.
  {
    type: 'slider',
    key: 'depthSpread',
    label: 'Depth Spread',
    min: 0,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.75,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. Folds into the per-layer cell size (dot density).
  // Default 1 ⇒ byte-identical to pre-refactor output.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `scroll` linearly over one loop. The depth is the
 * least-common spatial period across layers: each layer wraps at its own cell
 * size, so a scroll depth that is a whole multiple of every layer's cell period
 * yields a seamless loop. We use BASE_CELL (the nearest layer's period) scaled by
 * the depth-rate span; with the parallax rates chosen so the slowest layer also
 * completes a whole number of cell periods, the seam is invisible.
 */
const defaultModulations: Record<string, ParamModulation> = {
  scroll: {
    paramKey: 'scroll',
    enabled: true,
    // One full nearest-layer cell-period sweep per loop. Each layer's scroll is
    // depthRate * scroll and wraps mod its own cell, so the seam closes.
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_CELL * LAYER_COUNT],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared depth-layer math (must mirror parallax-dots.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

// Depth ∈ (0,1]: layer 0 = nearest (depth 1), last = farthest. Mirrors the GLSL.
function layerDepth(layer: number, depthSpread: number): number {
  // farthest layer has depth 1 - depthSpread, nearest 1.0
  return 1.0 - (layer / LAYER_COUNT) * depthSpread;
}

// Hash for per-layer per-cell jitter — mirrors the GLSL hash21 use loosely with
// a deterministic CPU hash (parity is for the STATIC bg/foreground structure,
// exact byte-match guaranteed at scroll=0 where motion term vanishes).
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — each depth layer uses a palette fg color
export const parallaxDots: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Dots',
  description: 'Depth-layered dot field scrolling in parallax over a dark void',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': fixed 5-layer unrolled loop of grid + dot math, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.2, composite_4_p75_ms: 4.4 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./parallax-dots.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const scroll = getParam(options, paramDefs, 'scroll');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const depthSpread = getParam(options, paramDefs, 'depthSpread');

      // Granularity folds into the nearest-layer cell size (lint checks key).
      return {
        u_baseCell: BASE_CELL / granularity,
        u_scroll: scroll,
        u_dotRadius: dotRadius,
        u_depthSpread: depthSpread,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = BASE_CELL / granularity;
    const scroll = getParam(options, paramDefs, 'scroll');
    const dotRadiusFrac = getParam(options, paramDefs, 'dotRadius');
    const depthSpread = getParam(options, paramDefs, 'depthSpread');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        // Composite back-to-front: farthest layer first, nearest last.
        for (let li = LAYER_COUNT - 1; li >= 0; li--) {
          const depth = layerDepth(li, depthSpread);
          // Near layers (depth→1) scroll fast & big; far layers slow & small.
          const cell = baseCell * depth;
          const dotR = cell * dotRadiusFrac;
          const sx = scroll * depth;

          // Layer-local coordinate with parallax scroll on x.
          const lx = x + sx;
          const ly = y - sx * 0.4;

          const cx = Math.floor(lx / cell);
          const cy = Math.floor(ly / cell);
          // Per-cell jitter so dots aren't a rigid grid.
          const jx = (hash21(cx + li * 13.0, cy) - 0.5) * cell * 0.4;
          const jy = (hash21(cx, cy + li * 7.0) - 0.5) * cell * 0.4;
          const ccx = (cx + 0.5) * cell + jx;
          const ccy = (cy + 0.5) * cell + jy;
          const dx = lx - ccx;
          const dy = ly - ccy;
          const dist = Math.sqrt(dx * dx + dy * dy);

          if (dist < dotR) {
            // Fog: dim far layers toward bg.
            const fog = depth;
            // Color: cycle palette fg by layer index.
            const ci = 1 + (li % (PALETTE_SIZE - 1));
            const c = colors[ci];
            r = Math.round(bg[0] * (1 - fog) + c[0] * fog);
            g = Math.round(bg[1] * (1 - fog) + c[1] * fog);
            b = Math.round(bg[2] * (1 - fog) + c[2] * fog);
          }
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
