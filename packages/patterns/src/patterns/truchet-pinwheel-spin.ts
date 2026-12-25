/**
 * truchet-pinwheel-spin.ts — Truchet tiles whose diagonal bars spin in place
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each tile holds a stable hash-derived base orientation; a host-resolved phase
 * (`pinwheelSpinPhase`) rotates every tile's bar about its own center so the
 * field reads as a grid of spinning Truchet strokes. Closed-form per-pixel — no
 * CPU maze pre-pass. The shader contains NO time math.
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
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'truchet-pinwheel-spin';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved spin angle (default 0 = static, Convention 2).
  {
    type: 'slider',
    key: 'pinwheelSpinPhase',
    label: 'Pinwheel Spin',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Tile Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Bar Width',
    min: 0.02,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'spinSpread',
    label: 'Spin Spread',
    min: 0,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps pinwheelSpinPhase across one full turn (2π) per 4s loop so
 * each tile completes exactly one rotation and the loop is seamless.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pinwheelSpinPhase: {
    paramKey: 'pinwheelSpinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — bars cycle through palette[0..7], bg = palette[0]
export const truchetPinwheelSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Truchet Pinwheel Spin',
  description: 'Grid of Truchet bars that spin in place about each tile center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one hash + one rotation (sin/cos) per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./truchet-pinwheel-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const pinwheelSpinPhase = getParam(options, paramDefs, 'pinwheelSpinPhase');
      const barWidth = getParam(options, paramDefs, 'barWidth');
      const spinSpread = getParam(options, paramDefs, 'spinSpread');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_pinwheelSpinPhase: pinwheelSpinPhase,
        u_barWidth: barWidth,
        u_spinSpread: spinSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const pinwheelSpinPhase = getParam(options, paramDefs, 'pinwheelSpinPhase');
    const barWidth = getParam(options, paramDefs, 'barWidth');
    const spinSpread = getParam(options, paramDefs, 'spinSpread');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, baseCellScale, granularity);

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        const fx = fr(fr(wx - cellX) - 0.5);
        const fy = fr(fr(wy - cellY) - 0.5);

        const h = hash21(cellX, cellY);
        const ang = fr(fr(fr(h * TWO_PI) + pinwheelSpinPhase) + fr(h * spinSpread));
        const ca = fr(Math.cos(ang));
        const sa = fr(Math.sin(ang));
        const ry = fr(fr(fx * sa) + fr(fy * ca));

        const bar = fr(Math.abs(ry));
        const onBar = bar <= barWidth ? 1 : 0;

        const bucketRaw = Math.floor(fr(h * PALETTE_SIZE));
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (onBar) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
