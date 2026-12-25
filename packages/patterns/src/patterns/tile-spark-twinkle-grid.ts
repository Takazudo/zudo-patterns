/**
 * tile-spark-twinkle-grid.ts — tile grid where individual tiles twinkle on their
 * own deterministic phase offset (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each tile carries a fixed palette color plus a per-tile hash phase offset, so
 * the modulatable `twinklePhase` makes tiles spark to peak brightness at
 * different moments — a scattered twinkle rather than a uniform pulse. NO time
 * math in the shader.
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

const PATTERN_NAME = 'tile-spark-twinkle-grid';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;
const TWO_PI = Math.PI * 2;

// CPU replica of the lib GLSL iqint1/hash21 (Inigo Quilez integer hash) so each
// tile's twinkle phase offset matches the .frag's hash21(vec2(col,row)). Magic
// constants are fixed by the iqint1 reference algorithm (lib/hash.glsl).
function iqint1(n: number): number {
  n = n >>> 0;
  n = ((n << 13) ^ n) >>> 0;
  n = (Math.imul(n, Math.imul(n, Math.imul(n, 15731) + 789221) + 1) + 1376312589) >>> 0;
  return n >>> 0;
}
const F32_VIEW = new Float32Array(1);
const U32_VIEW = new Uint32Array(F32_VIEW.buffer);
function f32bitsToUint(f: number): number {
  F32_VIEW[0] = f;
  return U32_VIEW[0] >>> 0;
}
function hash21(x: number, y: number): number {
  const a = iqint1(f32bitsToUint(x));
  const b = iqint1((f32bitsToUint(y) + a) >>> 0);
  return b / 4294967296;
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'twinklePhase',
    label: 'Twinkle Phase',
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
    key: 'twinkleGain',
    label: 'Twinkle Gain',
    min: 0.2,
    max: 2,
    step: 0.1,
    defaultValue: 0.9,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 advances twinklePhase one full cycle per 4s loop — seamless
 * (the per-tile cosines all return to start, integer rate).
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinklePhase: {
    paramKey: 'twinklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — tiles use palette[1..7], sparked tiles brighten in place
export const tileSparkTwinkleGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tile Spark Twinkle Grid',
  description: 'Tile grid where individual tiles twinkle on their own phase offset',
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
    loadFragSource: () => import('./tile-spark-twinkle-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const twinklePhase = getParam(options, paramDefs, 'twinklePhase');
      const tileScale = getParam(options, paramDefs, 'tileScale');
      const twinkleGain = getParam(options, paramDefs, 'twinkleGain');
      return {
        u_twinklePhase: twinklePhase,
        u_tileScale: tileScale * granularity,
        u_twinkleGain: twinkleGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const twinklePhase = getParam(options, paramDefs, 'twinklePhase');
    const tileScale = getParam(options, paramDefs, 'tileScale') * granularity;
    const twinkleGain = getParam(options, paramDefs, 'twinkleGain');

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

        const bucket = ((((col * 7 + row * 3) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
        const [br, bg, bb] = colors[bucket];

        const off = hash21(col, row);
        const tw = Math.cos((twinklePhase + off) * TWO_PI);
        // Static branch — hard spark test.
        const lit = tw >= 0.7 ? 1 : 0;

        const lr = Math.min(br * (1 + twinkleGain) + 0.1 * 255, 255);
        const lg = Math.min(bg * (1 + twinkleGain) + 0.1 * 255, 255);
        const lb = Math.min(bb * (1 + twinkleGain) + 0.1 * 255, 255);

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
