/**
 * growing-spot-bloom — grid of spots that grow from nothing to full size and
 * pop back, each on a per-cell-staggered cycle driven by a host-resolved phase
 * (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each cell has a hashed growth offset; its spot radius follows
 * fract(growthPhase + offset) so spots bloom from a point to the full dot and
 * reset, staggered across the grid like scattered flowers opening. The shader
 * contains NO time math.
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
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';
// Byte-exact CPU↔GPU hash mirror of lib/hash.glsl (hash21).
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'growing-spot-bloom';

const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved growth phase (cycles). Default 0 = static.
  {
    type: 'slider',
    key: 'growthPhase',
    label: 'Growth Phase',
    min: -4,
    max: 4,
    step: 0.005,
    defaultValue: 0,
  },
  // Maximum spot radius as a fraction of the half-cell. Default 0.9.
  {
    type: 'slider',
    key: 'spotMax',
    label: 'Max Spot Size',
    min: 0.3,
    max: 1,
    step: 0.01,
    defaultValue: 0.9,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps growthPhase across one full cycle per 4s loop, so
 * each spot completes exactly one bloom and resets at the seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  growthPhase: {
    paramKey: 'growthPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spots cycle through palette[1..7]; bg = palette[0]
export const growingSpotBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Growing Spot Bloom',
  description: 'Spots that bloom from a point to full size on staggered cycles',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a hash + a fract + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./growing-spot-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const growthPhase = getParam(options, paramDefs, 'growthPhase');
      const spotMax = getParam(options, paramDefs, 'spotMax');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_spotMax: spotMax,
        u_growthPhase: growthPhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const growthPhase = getParam(options, paramDefs, 'growthPhase');
    const spotMax = getParam(options, paramDefs, 'spotMax');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const maxR = half * spotMax;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        const cx = ci * cell + half;
        const cy = ri * cell + half;

        // Per-cell growth offset → staggered blooming. fract→[0,1).
        const offset = hash21(ci, ri);
        const gRaw = growthPhase + offset;
        const grow = gRaw - Math.floor(gRaw);
        // Hard 4-level quantize of the growth fraction for byte-stability.
        const level = Math.min(3, Math.floor(grow * 4));
        const spotR = maxR * (0.25 + 0.25 * level);

        const dx = lx - cx;
        const dy = ly - cy;
        const inside = dx * dx + dy * dy <= spotR * spotR;

        const colorIdx = (((ci * 2 + ri * 5) % 7) + 7) % 7 + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (inside) {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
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
