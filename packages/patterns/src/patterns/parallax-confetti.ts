/**
 * parallax-confetti.ts — parallax depth-layer confetti shards (animated)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646.
 *
 * Composites a small FIXED number of confetti-shard layers (LAYER_COUNT)
 * back-to-front over a dark background. Each layer is a jittered grid of small
 * rotated rectangular shards at a different depth: nearer layers have larger
 * shards, scroll/fall faster, and are brighter; far layers are tiny and fogged.
 * The stack reads as confetti drifting through 3D space. Motion comes from a
 * modulatable `scroll` phase param — the shader contains NO time math;
 * `scroll` is host-resolved per frame.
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

const PATTERN_NAME = 'parallax-confetti';

const PALETTE_SIZE = 8;

// CONSTANT unroll bound — GLSL loop bounds must be constant, so LAYER_COUNT
// stays a const (not promoted to a uniform).
const LAYER_COUNT = 5;

// Nearest-layer confetti grid cell size (px) before granularity fold.
const BASE_CELL = 110.0;

// Depth-spread falloff (0.75) and shard size are now the `depthSpread` /
// `shardScale` structural sliders below (defaults reproduce the old constants).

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
  // Shard size multiplier on both rectangular half-extents. Default 1.0 ≡ old
  // hardcoded extents. Higher → chunkier confetti.
  {
    type: 'slider',
    key: 'shardScale',
    label: 'Shard Scale',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    defaultValue: 1.0,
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
    depths: [BASE_CELL * LAYER_COUNT],
  },
};

function layerDepth(layer: number, depthSpread: number): number {
  return 1.0 - (layer / LAYER_COUNT) * depthSpread;
}

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 91.7 + y * 47.3) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each shard cell picks a palette fg color by hash
export const parallaxConfetti: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Confetti',
  description: 'Confetti shards drifting through parallax depth, sized + fogged',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': fixed 5-layer unrolled grid + rotated-rect test, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.4, composite_4_p75_ms: 4.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./parallax-confetti.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scroll = getParam(options, paramDefs, 'scroll');
      const shardScale = getParam(options, paramDefs, 'shardScale');
      const depthSpread = getParam(options, paramDefs, 'depthSpread');
      return {
        u_baseCell: BASE_CELL / granularity,
        u_scroll: scroll,
        u_shardScale: shardScale,
        u_depthSpread: depthSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = BASE_CELL / granularity;
    const scroll = getParam(options, paramDefs, 'scroll');
    const shardScale = getParam(options, paramDefs, 'shardScale');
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
          const cell = baseCell * depth;
          const sx = scroll * depth;
          // Confetti falls diagonally (down + sideways) with depth.
          const lx = x + sx * 0.5;
          const ly = y + sx;

          const cx = Math.floor(lx / cell);
          const cy = Math.floor(ly / cell);
          const h0 = hash21(cx + li * 31.0, cy + li * 19.0);
          const jx = (hash21(cx + 5.0, cy) - 0.5) * cell * 0.5;
          const jy = (hash21(cx, cy + 9.0) - 0.5) * cell * 0.5;
          const ccx = (cx + 0.5) * cell + jx;
          const ccy = (cy + 0.5) * cell + jy;
          // Shard half-extents (rectangular, size by depth + per-cell variance).
          // shardScale=1.0 → byte-identical to the old extents (x*1.0 ≡ x).
          const hw = cell * (0.10 + 0.10 * h0) * shardScale;
          const hh = cell * (0.04 + 0.05 * h0) * shardScale;
          // Per-cell rotation.
          const ang = h0 * Math.PI * 2.0;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const dx = lx - ccx;
          const dy = ly - ccy;
          const rx = dx * ca + dy * sa;
          const ry = -dx * sa + dy * ca;

          if (Math.abs(rx) < hw && Math.abs(ry) < hh) {
            const fog = depth;
            const ci = 1 + (Math.floor(h0 * 7.0) % (PALETTE_SIZE - 1));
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
