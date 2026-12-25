/**
 * circuit-current-flow.ts — orthogonal circuit traces with current flowing along
 * them (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A square grid of horizontal/vertical traces. A current pulse travels along the
 * traces: pixels on a trace are bucketed by (position-along-trace − flowPhase),
 * hard-floored into palette bands so the "current" reads as moving dashes of
 * color. Background fills the gaps between traces. Motion comes entirely from the
 * host-resolved `flowPhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'circuit-current-flow';

const PALETTE_SIZE = 8;
// Base cell size in pixels at granularity=1. granularity divides this.
const BASE_CELL = 64;

const paramDefs: ParamDef[] = [
  // Motion carrier — current travelling along traces. Default 0 = static.
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Trace half-width as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Number of current bands per cell (structural). Integer step → exact uniform.
  {
    type: 'slider',
    key: 'flowBands',
    label: 'Flow Bands',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band per loop → seamless current scroll
  },
};

// scheme-mode: indexed — traces cycle through palette[1..7]; gaps = palette[0]
export const circuitCurrentFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Circuit Current Flow',
  description: 'Orthogonal circuit traces with current pulsing along them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./circuit-current-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const traceWidth = getParam(options, paramDefs, 'traceWidth');
      const flowBands = getParam(options, paramDefs, 'flowBands');
      const cell = Math.fround(BASE_CELL / granularity);
      // Uniform order matches 'uniform float …' in circuit-current-flow.frag.
      return {
        u_cell: cell,
        u_flowPhase: flowPhase,
        u_traceWidth: traceWidth,
        u_flowBands: flowBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const flowBands = getParam(options, paramDefs, 'flowBands');
    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Position within the cell [0,1).
        const fx = x / cell - Math.floor(x / cell);
        const fy = y / cell - Math.floor(y / cell);
        // Distance from the nearest trace centerline (traces run on cell edges).
        const dh = Math.min(fy, 1 - fy); // horizontal trace distance
        const dv = Math.min(fx, 1 - fx); // vertical trace distance

        const onH = dh < traceWidth;
        const onV = dv < traceWidth;

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (onH || onV) {
          // Position along whichever trace is closest; vertical traces carry
          // current along y, horizontal along x.
          const along = dv <= dh ? y / cell : x / cell;
          const band = along * flowBands - flowPhase;
          const bucketRaw = Math.floor(band);
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const c = colors[(bucket % 7) + 1];
          r = c[0];
          g = c[1];
          b = c[2];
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
