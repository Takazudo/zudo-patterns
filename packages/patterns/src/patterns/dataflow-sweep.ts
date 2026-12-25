/**
 * dataflow-sweep.ts — angular dataflow sweep over a node grid
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A grid of nodes around the canvas center. An angular sweep (like a radar arm)
 * rotates: each node is bucketed by (angle-about-center / 2π − sweepPhase),
 * hard-floored into palette bands so colour rotates around the network as the
 * dataflow line sweeps. Motion comes entirely from the host-resolved
 * `sweepPhase` param — the shader contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'dataflow-sweep';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 48; // node spacing px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Node radius as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'nodeRadius',
    label: 'Node Radius',
    min: 0.1,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Number of angular sectors the sweep is quantized into (structural).
  {
    type: 'slider',
    key: 'sectors',
    label: 'Sectors',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full rotation per loop → seamless radar sweep
  },
};

// scheme-mode: indexed — nodes cycle through palette[1..7]; gaps = palette[0]
export const dataflowSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dataflow Sweep',
  description: 'Node grid swept by a rotating angular dataflow arm',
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
    loadFragSource: () => import('./dataflow-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const nodeRadius = getParam(options, paramDefs, 'nodeRadius');
      const sectors = getParam(options, paramDefs, 'sectors');
      const cell = Math.fround(BASE_CELL / granularity);
      return {
        u_cell: cell,
        u_sweepPhase: sweepPhase,
        u_nodeRadius: nodeRadius,
        u_sectors: sectors,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const nodeRadius = getParam(options, paramDefs, 'nodeRadius');
    const sectors = getParam(options, paramDefs, 'sectors');
    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const cxPix = width / 2;
    const cyPix = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fx = x / cell - Math.floor(x / cell) - 0.5;
        const fy = y / cell - Math.floor(y / cell) - 0.5;
        const dNode = Math.sqrt(fx * fx + fy * fy);

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (dNode < nodeRadius) {
          // Angle of this pixel about the canvas center → sweep sector.
          const angle = Math.atan2(y - cyPix, x - cxPix);
          const ang01 = angle / TWO_PI + 0.5;
          const band = ang01 * sectors - sweepPhase;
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
