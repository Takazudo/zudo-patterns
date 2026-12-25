/**
 * mosaic-crest-wave-glow.ts — mosaic tile grid lit by a travelling sine-wave
 * crest of brightness (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each tile carries a fixed palette color; a diagonal sine wave whose phase is
 * the modulatable `wavePhase` brightens the tiles at its crest, so a band of
 * glow rolls across the mosaic. NO time math in the shader.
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

const PATTERN_NAME = 'mosaic-crest-wave-glow';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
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
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Crests',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls wavePhase by one full wave period per 4s loop —
 * seamless because the cosine argument advances an integer number of cycles.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — mosaic tiles use palette[1..7], glow brightens in place
export const mosaicCrestWaveGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mosaic Crest Wave Glow',
  description: 'Mosaic tile grid lit by a travelling sine-wave crest of brightness',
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
    loadFragSource: () => import('./mosaic-crest-wave-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      const tileScale = getParam(options, paramDefs, 'tileScale');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      return {
        u_wavePhase: wavePhase,
        u_tileScale: tileScale * granularity,
        u_waveFreq: waveFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');
    const tileScale = getParam(options, paramDefs, 'tileScale') * granularity;
    const waveFreq = getParam(options, paramDefs, 'waveFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / tileScale;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);

        const bucket = ((((col * 5 + row * 2) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
        const [br, bg, bb] = colors[bucket];

        const arg = ((col + row) / tileScale) * waveFreq - wavePhase;
        const wave = Math.cos(arg * TWO_PI);
        // Static branch — hard crest test.
        const lit = wave >= 0.6 ? 1 : 0;

        const lr = Math.min(br * 1.7 + 0.2 * 255, 255);
        const lg = Math.min(bg * 1.7 + 0.2 * 255, 255);
        const lb = Math.min(bb * 1.7 + 0.2 * 255, 255);

        const idx = (y * width + x) * 4;
        data[idx] = lit ? lr : br;
        data[idx + 1] = lit ? lg : bg;
        data[idx + 2] = lit ? lb : bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
