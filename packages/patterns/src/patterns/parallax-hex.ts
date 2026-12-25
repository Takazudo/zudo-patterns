/**
 * parallax-hex.ts — parallax depth-layer hex-cell field (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646.
 *
 * Composites a small FIXED number of hexagonal-cell layers (LAYER_COUNT)
 * back-to-front over a dark background. Each layer is a hex grid at a different
 * depth: nearer layers have larger hexes, scroll faster, and are brighter; far
 * layers are smaller and fogged toward the background. Only hex cells whose
 * (hashed) "lit" flag passes are painted, so each depth contributes a sparse
 * lattice and the stack reads as a parallax 3D honeycomb tunnel. Motion comes
 * from a modulatable `scroll` phase param — the shader has NO time math.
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

const PATTERN_NAME = 'parallax-hex';

const PALETTE_SIZE = 8;

// CONSTANT unroll bound — GLSL loop bounds must be constant, so LAYER_COUNT
// stays a const (not promoted to a uniform).
const LAYER_COUNT = 5;

// Nearest-layer hex "size" (center-to-corner, px) before granularity fold.
const BASE_HEX = 70.0;

// Lit-cell fraction (LIT_FRAC=0.55) and depth-spread falloff (0.75) are now the
// `litFraction` / `depthSpread` structural sliders below (defaults reproduce the
// old constants).

const paramDefs: ParamDef[] = [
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
  // seedRandomize:false (0 PRNG draws), not modulatable (scroll carries motion).
  //
  // Fraction of hex cells lit per layer (hash threshold). Default 0.55 ≡ old
  // LIT_FRAC. Higher → denser honeycomb.
  {
    type: 'slider',
    key: 'litFraction',
    label: 'Lit Fraction',
    min: 0.05,
    max: 1,
    step: 0.01,
    defaultValue: 0.55,
  },
  // Depth spread between nearest and farthest layer. Default 0.75 ≡ old falloff.
  {
    type: 'slider',
    key: 'depthSpread',
    label: 'Depth Spread',
    min: 0,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.75,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scroll: {
    paramKey: 'scroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_HEX * 3 * LAYER_COUNT],
  },
};

function layerDepth(layer: number, depthSpread: number): number {
  return 1.0 - (layer / LAYER_COUNT) * depthSpread;
}

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 269.5 + y * 183.3) * 43758.5453123;
  return s - Math.floor(s);
}

// Hex grid: returns {cellX, cellY, hexDist} for pointy-top axial-ish grid.
// hexDist is the max-of-3-projections hex distance, ∈ [0,1] inside a cell.
// Mirrors the GLSL hexCell() exactly.
function hexInfo(px: number, py: number, size: number): {
  cx: number;
  cy: number;
  hd: number;
} {
  // Hex metrics for pointy-top layout.
  const w = size * Math.sqrt(3.0); // horizontal spacing
  const h = size * 1.5; // vertical spacing
  // Candidate cell by simple rounding in two interleaved offset grids.
  const row = Math.round(py / h);
  const xOff = row % 2 === 0 ? 0 : w * 0.5;
  const col = Math.round((px - xOff) / w);
  const ccx = col * w + xOff;
  const ccy = row * h;
  const dx = px - ccx;
  const dy = py - ccy;
  // Approximate hex distance via 2D radial / size (cheap, parity-safe).
  const hd = Math.sqrt(dx * dx + dy * dy) / size;
  return { cx: col, cy: row, hd };
}

// scheme-mode: indexed — each depth layer uses a palette fg color
export const parallaxHex: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Hex',
  description: 'Depth-fogged hexagonal honeycomb layers scrolling in parallax',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': fixed 5-layer unrolled hex-grid math, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.6, composite_4_p75_ms: 5.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./parallax-hex.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scroll = getParam(options, paramDefs, 'scroll');
      const litFraction = getParam(options, paramDefs, 'litFraction');
      const depthSpread = getParam(options, paramDefs, 'depthSpread');
      return {
        u_baseHex: BASE_HEX / granularity,
        u_scroll: scroll,
        u_litFraction: litFraction,
        u_depthSpread: depthSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseHex = BASE_HEX / granularity;
    const scroll = getParam(options, paramDefs, 'scroll');
    const litFraction = getParam(options, paramDefs, 'litFraction');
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

        for (let li = LAYER_COUNT - 1; li >= 0; li--) {
          const depth = layerDepth(li, depthSpread);
          const size = baseHex * depth;
          const sx = scroll * depth;
          const lx = x + sx;
          const ly = y - sx * 0.3;

          const { cx, cy, hd } = hexInfo(lx, ly, size);
          // Lit test per cell.
          const lit = hash21(cx + li * 17.0, cy + li * 5.0);
          // Hex outline ring: draw the cell border band, fade interior.
          if (lit < litFraction && hd < 0.92) {
            const fog = depth;
            const ci = 1 + (li % (PALETTE_SIZE - 1));
            const c = colors[ci];
            // Border emphasis: brighter near the cell edge.
            const edge = hd > 0.6 ? 1.0 : 0.55;
            const w2 = fog * edge;
            r = Math.round(bg[0] * (1 - w2) + c[0] * w2);
            g = Math.round(bg[1] * (1 - w2) + c[1] * w2);
            b = Math.round(bg[2] * (1 - w2) + c[2] * w2);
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
