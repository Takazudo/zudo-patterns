/**
 * memphis-bounce-blocks — Memphis-style grid of bold blocks that bounce
 * vertically in a travelling wave (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * A grid of squat Memphis blocks, each offset vertically by a cosine of its
 * column plus a host-resolved `bouncePhase`, so the blocks bob up and down in a
 * playful Memphis-Milano wave. The shader contains NO time math.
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

const PATTERN_NAME = 'memphis-bounce-blocks';

const PALETTE_SIZE = 8;
const BASE_CELL = 72;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved bounce phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'bouncePhase',
    label: 'Bounce Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Bounce amplitude as a fraction of the cell. Default 0.28.
  {
    type: 'slider',
    key: 'bounceAmp',
    label: 'Bounce Amplitude',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Block half-size as a fraction of the half-cell. Default 0.7.
  {
    type: 'slider',
    key: 'blockScale',
    label: 'Block Scale',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps bouncePhase over one full cycle per 4s loop.
 * Integer rate + 2π depth → seamless loop (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  bouncePhase: {
    paramKey: 'bouncePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — blocks cycle through palette[1..7]; bg = palette[0]
export const memphisBounceBlocks: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Memphis Bounce Blocks',
  description: 'Memphis-style blocks bobbing up and down in a travelling bounce wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a cosine, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./memphis-bounce-blocks.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bouncePhase = getParam(options, paramDefs, 'bouncePhase');
      const bounceAmp = getParam(options, paramDefs, 'bounceAmp');
      const blockScale = getParam(options, paramDefs, 'blockScale');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_bounceAmp: bounceAmp,
        u_blockScale: blockScale,
        u_bouncePhase: bouncePhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const bouncePhase = getParam(options, paramDefs, 'bouncePhase');
    const bounceAmp = getParam(options, paramDefs, 'bounceAmp');
    const blockScale = getParam(options, paramDefs, 'blockScale');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const blockHalf = half * blockScale;
    const amp = cell * bounceAmp;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        // Per-column vertical bounce offset (seed-independent).
        const bounce = amp * Math.cos(ci * 1.3 - bouncePhase);

        const fx = lx - (ci * cell + half);
        const fy = ly - (ri * cell + half) - bounce;

        const inside = Math.abs(fx) <= blockHalf && Math.abs(fy) <= blockHalf;

        const colorIdx = (((((ci * 3 + ri * 5) % 7) + 7) % 7)) + 1; // 1..7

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
