/**
 * blink-dot-array — grid of dots that blink on and off at per-cell-staggered
 * phases driven by a host-resolved phase (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each cell gets a hashed phase offset, and a dot is drawn only when
 * cos(blinkPhase + offset) clears a threshold — so dots wink on and off in a
 * scattered, twinkling rhythm as the host-resolved `blinkPhase` advances. The
 * shader contains NO time math.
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

const PATTERN_NAME = 'blink-dot-array';

const PALETTE_SIZE = 8;
const BASE_CELL = 34;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved blink phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Dot radius as a fraction of the half-cell. Default 0.7.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.2,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.7,
  },
  // Fraction of dots lit at any moment (threshold). Default 0.5.
  {
    type: 'slider',
    key: 'onFraction',
    label: 'On Fraction',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps blinkPhase across one full 2π cycle per 4s loop,
 * so every dot completes a whole blink period and returns to its start at the
 * seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const blinkDotArray: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Blink Dot Array',
  description: 'Dot grid that winks on and off in a scattered twinkling rhythm',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a hash + a cosine + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./blink-dot-array.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const onFraction = getParam(options, paramDefs, 'onFraction');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_dotSize: dotSize,
        u_onFraction: onFraction,
        u_blinkPhase: blinkPhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const onFraction = getParam(options, paramDefs, 'onFraction');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const dotR = half * dotSize;
    // cos>=thresh lights the dot. Higher onFraction ⇒ lower threshold ⇒ more lit.
    const thresh = 1 - 2 * onFraction;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        const cx = ci * cell + half;
        const cy = ri * cell + half;

        const dx = lx - cx;
        const dy = ly - cy;
        const inCircle = dx * dx + dy * dy <= dotR * dotR;

        // Per-cell phase offset → staggered blinking.
        const offset = hash21(ci, ri) * TWO_PI;
        const lit = Math.cos(blinkPhase + offset) >= thresh;

        const colorIdx = (((ci * 5 + ri * 3) % 7) + 7) % 7 + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (inCircle && lit) {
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
