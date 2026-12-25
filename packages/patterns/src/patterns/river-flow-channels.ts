/**
 * river-flow-channels.ts — meandering river channels flowing downstream (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Builds horizontal meandering river channels: the vertical coordinate is warped
 * by a sine meander, then the result is banded so each channel/bank reads as a
 * distinct palette stripe. A modulatable phase param (`flowPhase`) scrolls the
 * meander longitudinally so the water appears to flow downstream. The shader
 * contains NO time math: `flowPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'river-flow-channels';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of parallel channel/bank bands across the canvas.
  {
    type: 'slider',
    key: 'channelBands',
    label: 'Channel Bands',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  // Meander amplitude — how far the channels swing sideways.
  {
    type: 'slider',
    key: 'meanderAmp',
    label: 'Meander Amount',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Meander frequency — number of bends along the flow direction.
  {
    type: 'slider',
    key: 'meanderFreq',
    label: 'Meander Frequency',
    min: 0.5,
    max: 8,
    step: 0.1,
    defaultValue: 2.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full meander period per loop → seamless downstream flow
  },
};

// scheme-mode: indexed — channel bands cycle through palette[0..7]
export const riverFlowChannels: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'River Flow Channels',
  description: 'Meandering river channels flowing downstream across the terrain',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./river-flow-channels.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const channelBands = getParam(options, paramDefs, 'channelBands');
      const meanderAmp = getParam(options, paramDefs, 'meanderAmp');
      const meanderFreq = getParam(options, paramDefs, 'meanderFreq');

      return {
        u_channelBands: channelBands * granularity, // channelBands + granularity
        u_flowPhase: flowPhase,
        u_meanderAmp: meanderAmp,
        u_meanderFreq: meanderFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const channelBands = getParam(options, paramDefs, 'channelBands');
    const bands = channelBands * granularity;

    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const meanderAmp = getParam(options, paramDefs, 'meanderAmp');
    const meanderFreq = getParam(options, paramDefs, 'meanderFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Meander warps the vertical coordinate; flowPhase scrolls it along x.
        const meander = meanderAmp * Math.sin((nx + flowPhase) * meanderFreq * TWO_PI);
        const warped = ny + meander;

        const band = Math.floor(warped * bands);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
