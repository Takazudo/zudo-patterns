/**
 * trace-glow-run.ts — diagonal circuit traces with a glow running along them
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * Parallel diagonal traces (constant slope). Within each trace strip a glow band
 * runs lengthwise: pixels are bucketed by (along-trace − glowPhase), hard-floored
 * into palette bands so a coloured glow streaks along the diagonal conduits.
 * Motion comes entirely from the host-resolved `glowPhase` param — the shader
 * contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'trace-glow-run';

const PALETTE_SIZE = 8;
const BASE_PITCH = 40; // diagonal trace pitch px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'glowPhase',
    label: 'Glow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Trace width as a fraction of the pitch (structural).
  {
    type: 'slider',
    key: 'traceFill',
    label: 'Trace Fill',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Glow bands per pitch-length along the trace (structural).
  {
    type: 'slider',
    key: 'glowBands',
    label: 'Glow Bands',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  glowPhase: {
    paramKey: 'glowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one glow-band per loop → seamless glow run
  },
};

// scheme-mode: indexed — glow cycles through palette[1..7]; gaps = palette[0]
export const traceGlowRun: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Trace Glow Run',
  description: 'Diagonal circuit traces with a glow streaking along them',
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
    loadFragSource: () => import('./trace-glow-run.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const glowPhase = getParam(options, paramDefs, 'glowPhase');
      const traceFill = getParam(options, paramDefs, 'traceFill');
      const glowBands = getParam(options, paramDefs, 'glowBands');
      const pitch = Math.fround(BASE_PITCH / granularity);
      return {
        u_pitch: pitch,
        u_glowPhase: glowPhase,
        u_traceFill: traceFill,
        u_glowBands: glowBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const glowPhase = getParam(options, paramDefs, 'glowPhase');
    const traceFill = getParam(options, paramDefs, 'traceFill');
    const glowBands = getParam(options, paramDefs, 'glowBands');
    const pitch = Math.fround(BASE_PITCH / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Diagonal coords: across = x - y (selects the trace strip),
        // along = x + y (runs lengthwise along the trace).
        const across = (x - y) / pitch;
        const along = (x + y) / pitch;
        const acrossFrac = across - Math.floor(across);

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (acrossFrac < traceFill) {
          const band = along * glowBands - glowPhase;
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
