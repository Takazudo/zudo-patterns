/**
 * interlace-surge-procession.ts — interlaced bands marching in a wave-like
 * procession (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Builds an interlaced over/under band field whose crossing wave marches across
 * the canvas in a procession, the surge front advancing via the modulatable
 * `interlaceSurgePhase` param. NO time math in the shader — phase is
 * host-resolved per frame.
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

const PATTERN_NAME = 'interlace-surge-procession';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 50;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'interlaceSurgePhase',
    label: 'Surge March',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'interlaceRows',
    label: 'Interlace Rows',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  interlaceSurgePhase: {
    paramKey: 'interlaceSurgePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full march per loop → seamless procession
  },
};

// scheme-mode: indexed — interlace bands cycle through palette[0..7]
export const interlaceSurgeProcession: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Interlace Surge Procession',
  description: 'Interlaced bands marching in a wave-like procession — minimal GPU cost',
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
    loadFragSource: () => import('./interlace-surge-procession.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const interlaceSurgePhase = getParam(options, paramDefs, 'interlaceSurgePhase');
      const interlaceRows = getParam(options, paramDefs, 'interlaceRows');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      return {
        u_interlaceSurgePhase: interlaceSurgePhase,
        u_cellScale: BASE_CELL * granularity,
        u_interlaceRows: interlaceRows,
        u_waveAmp: waveAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const interlaceSurgePhase = getParam(options, paramDefs, 'interlaceSurgePhase');
    const interlaceRows = getParam(options, paramDefs, 'interlaceRows');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = y / cellScale;
      for (let x = 0; x < width; x++) {
        const ux = x / cellScale;

        const row = Math.floor(uy * interlaceRows);
        // The crossing wave marches across X with the surge phase; alternate
        // rows are offset half a phase so they interlace over/under.
        const surge = ux - interlaceSurgePhase;
        const wave = waveAmp * Math.sin((surge + row * 0.5) * TWO_PI);
        const band = row + ux + wave;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
