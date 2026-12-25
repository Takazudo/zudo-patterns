/**
 * checker-tile-flip-cascade.ts — checkerboard tiles flip color in a diagonal
 * cascade (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each checker tile has a front and a back palette face; the modulatable
 * `flipPhase` advances a flip whose per-tile delay marches along the diagonal,
 * so the board flips face in a rolling cascade. NO time math in the shader.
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

const PATTERN_NAME = 'checker-tile-flip-cascade';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flipPhase',
    label: 'Flip Phase',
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
    key: 'cascadeSpan',
    label: 'Cascade Spread',
    min: 1,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances flipPhase through one full flip cycle per 4s
 * loop — seamless (fract-wrapping local time, integer rate).
 */
const defaultModulations: Record<string, ParamModulation> = {
  flipPhase: {
    paramKey: 'flipPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — both checker faces use palette[1..7]
export const checkerTileFlipCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Checker Tile Flip Cascade',
  description: 'Checkerboard tiles flipping color in a diagonal cascade',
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
    loadFragSource: () => import('./checker-tile-flip-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flipPhase = getParam(options, paramDefs, 'flipPhase');
      const tileScale = getParam(options, paramDefs, 'tileScale');
      const cascadeSpan = getParam(options, paramDefs, 'cascadeSpan');
      return {
        u_flipPhase: flipPhase,
        u_tileScale: tileScale * granularity,
        u_cascadeSpan: cascadeSpan,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flipPhase = getParam(options, paramDefs, 'flipPhase');
    const tileScale = getParam(options, paramDefs, 'tileScale') * granularity;
    const cascadeSpan = getParam(options, paramDefs, 'cascadeSpan');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / tileScale;
    const span = Math.max(cascadeSpan, 0.0001);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);

        const parity = (((col + row) % 2) + 2) % 2;
        const front = ((((col * 2 + row) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
        const back = ((((col + row * 2 + 3) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;

        const delay = (col + row) / span;
        const local = (flipPhase - delay) - Math.floor(flipPhase - delay);
        // Static branch — hard flip at the half mark.
        const flipped = local >= 0.5 ? 1 : 0;
        let b = flipped ? back : front;
        b = parity < 0.5 ? b : (b === front ? back : front);

        const [cr, cg, cb] = colors[b];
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
