/**
 * bus-blink-sequence.ts — vertical bus columns blinking in sequence
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A row of vertical bus columns subdivided into stacked segments (a grid). Each
 * segment lights up in a marching sequence: segments are bucketed by
 * (columnIndex + rowIndex − blinkPhase), hard-floored into palette bands so the
 * bus blinks like a sequencer / LED matrix sweeping through its cells. Motion
 * comes entirely from the host-resolved `blinkPhase` param — NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'bus-blink-sequence';

const PALETTE_SIZE = 8;
const BASE_CELL = 46; // segment size px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Gap between bus segments as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'segGap',
    label: 'Segment Gap',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.15,
  },
  // Diagonal skew of the marching sequence (rows-per-column, structural).
  {
    type: 'slider',
    key: 'skew',
    label: 'Sequence Skew',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one segment-step per loop → seamless sequencer march
  },
};

// scheme-mode: indexed — segments cycle through palette[1..7]; gaps = palette[0]
export const busBlinkSequence: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bus Blink Sequence',
  description: 'Vertical bus columns blinking in a marching sequencer pattern',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./bus-blink-sequence.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
      const segGap = getParam(options, paramDefs, 'segGap');
      const skew = getParam(options, paramDefs, 'skew');
      const cell = Math.fround(BASE_CELL / granularity);
      return {
        u_cell: cell,
        u_blinkPhase: blinkPhase,
        u_segGap: segGap,
        u_skew: skew,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
    const segGap = getParam(options, paramDefs, 'segGap');
    const skew = getParam(options, paramDefs, 'skew');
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
        const colIdx = Math.floor(x / cell);
        const rowIdx = Math.floor(y / cell);
        const fx = x / cell - colIdx;
        const fy = y / cell - rowIdx;

        // Inside the segment body (gap forms the dark grid lines).
        const inSeg =
          fx > segGap * 0.5 &&
          fx < 1 - segGap * 0.5 &&
          fy > segGap * 0.5 &&
          fy < 1 - segGap * 0.5;

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (inSeg) {
          const band = colIdx + rowIdx * skew - blinkPhase;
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
