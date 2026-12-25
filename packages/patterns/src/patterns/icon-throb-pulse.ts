/**
 * icon-throb-pulse.ts — grid of rounded-square icons that throb in size (animated).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid of rounded-square "icon" tiles (Chebyshev-distance
 * metric). Each icon throbs: its half-size oscillates with a per-cell
 * hash-offset cosine driven by the host-resolved `throbPhase` (default 0, NO
 * time math). Color bucket comes from the canonical hash22 (stable per cell).
 * Hard size threshold keeps CPU/GPU static-branch parity.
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
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'icon-throb-pulse';

const PALETTE_SIZE = 8;
const BASE_CELL = 46;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Base icon half-size as fraction of half-cell.
  {
    type: 'slider',
    key: 'iconSize',
    label: 'Icon Size',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.55,
  },
  // Throb amplitude as fraction of half-cell (how much the size swings).
  {
    type: 'slider',
    key: 'throbAmount',
    label: 'Throb Amount',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Corner rounding radius (0 = sharp square, 1 = circle).
  {
    type: 'slider',
    key: 'cornerRound',
    label: 'Corner Round',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — icons colored from palette[1..7]
export const iconThrobPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Icon Throb Pulse',
  description: 'Grid of rounded-square icons throbbing in size — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./icon-throb-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');
      const iconSize = getParam(options, paramDefs, 'iconSize');
      const throbAmount = getParam(options, paramDefs, 'throbAmount');
      const cornerRound = getParam(options, paramDefs, 'cornerRound');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_throbPhase: throbPhase,
        u_iconSize: iconSize,
        u_throbAmount: throbAmount,
        u_cornerRound: cornerRound,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const throbPhase = getParam(options, paramDefs, 'throbPhase');
    const iconSize = getParam(options, paramDefs, 'iconSize');
    const throbAmount = getParam(options, paramDefs, 'throbAmount');
    const cornerRound = getParam(options, paramDefs, 'cornerRound');

    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const gy = y / cell;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        const [h0, h1] = hash22(ci, cj);
        // Throb: half-size oscillates with per-cell phase offset.
        const throb = Math.cos((throbPhase + h0) * TWO_PI);
        const half = iconSize * 0.5 + throbAmount * 0.5 * throb;

        const ax = Math.abs(lx);
        const ay = Math.abs(ly);
        // Rounded-square metric: blend Chebyshev (square) and Euclidean (circle).
        const cheb = Math.max(ax, ay);
        const eucl = Math.sqrt(ax * ax + ay * ay);
        const d = cheb * (1 - cornerRound) + eucl * cornerRound;

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (d < half) {
          const bucketRaw = Math.floor(h1 * 7) + 1; // palette[1..7]
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const safe = bucket === 0 ? 1 : bucket;
          [r, g, b] = colors[safe];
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
