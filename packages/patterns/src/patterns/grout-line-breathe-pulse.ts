/**
 * grout-line-breathe-pulse.ts — tile grid whose grout lines rhythmically
 * expand and contract (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Square tiles carry fixed palette colors; the grout band width is driven by a
 * cosine of the modulatable `breathePhase`, so the joints appear to breathe.
 * NO time math in the shader — `breathePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'grout-line-breathe-pulse';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'tileScale',
    label: 'Tile Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'groutBase',
    label: 'Grout Base',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'breatheAmp',
    label: 'Breathe Amount',
    min: 0,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 swings breathePhase through one full cycle per 4s loop —
 * seamless because the cosine returns to its start value (integer rate).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — tiles use palette[1..7], grout is palette[0]
export const groutLineBreathePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Grout Line Breathe Pulse',
  description: 'Tile grid whose grout lines rhythmically expand and contract',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./grout-line-breathe-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const tileScale = getParam(options, paramDefs, 'tileScale');
      const groutBase = getParam(options, paramDefs, 'groutBase');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
      return {
        u_breathePhase: breathePhase,
        u_tileScale: tileScale * granularity,
        u_groutBase: groutBase,
        u_breatheAmp: breatheAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const tileScale = getParam(options, paramDefs, 'tileScale') * granularity;
    const groutBase = getParam(options, paramDefs, 'groutBase');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / tileScale;

    let gw = groutBase + breatheAmp * Math.cos(breathePhase * TWO_PI);
    gw = Math.max(0, Math.min(gw, 0.49));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cell);
      const fy = (y / cell) - Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);
        const fx = (x / cell) - Math.floor(x / cell);

        const bucket = ((((col * 3 + row * 7) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
        const grout = fx < gw || fy < gw;
        const [cr, cg, cb] = grout ? colors[0] : colors[bucket];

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
