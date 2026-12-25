/**
 * brick-stack-lay-on.ts — running-bond brick wall that lays on course-by-course
 * from the bottom up (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * A build frontier driven by the modulatable `layPhase` scans upward; bricks
 * below it are colored, bricks above stay background — so the wall appears to be
 * stacked in real time. NO time math in the shader.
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

const PATTERN_NAME = 'brick-stack-lay-on';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layPhase',
    label: 'Lay Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'brickScale',
    label: 'Brick Rows',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'aspect',
    label: 'Brick Aspect',
    min: 1,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps layPhase from 0 to 1 over the 4s loop — the wall
 * fully builds then snaps back to empty, seamless because the sawtooth wraps and
 * the rate is an integer.
 */
const defaultModulations: Record<string, ParamModulation> = {
  layPhase: {
    paramKey: 'layPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — laid bricks use palette[1..7], gaps are palette[0]
export const brickStackLayOn: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Brick Stack Lay On',
  description: 'Running-bond brick wall that stacks on course-by-course from the bottom',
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
    loadFragSource: () => import('./brick-stack-lay-on.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const layPhase = getParam(options, paramDefs, 'layPhase');
      const brickScale = getParam(options, paramDefs, 'brickScale');
      const aspect = getParam(options, paramDefs, 'aspect');
      return {
        u_layPhase: layPhase,
        u_brickScale: brickScale * granularity,
        u_aspect: aspect,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const layPhase = getParam(options, paramDefs, 'layPhase');
    const brickScale = getParam(options, paramDefs, 'brickScale') * granularity;
    const aspect = getParam(options, paramDefs, 'aspect');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cellH = shortEdge / brickScale;
    const cellW = cellH * aspect;

    const laid = (layPhase - Math.floor(layPhase)) * brickScale;
    const rowsTotal = Math.ceil(height / cellH);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cellH);
      const shift = (((row % 2) + 2) % 2) * 0.5 * cellW;
      const fromBottom = rowsTotal - 1 - row;
      for (let x = 0; x < width; x++) {
        const col = Math.floor((x + shift) / cellW);

        const baseBand = row * 2 + col;
        const bucket = (((baseBand % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;

        // Static branch — hard reveal.
        const on = fromBottom <= laid ? 1 : 0;
        const [cr, cg, cb] = on ? colors[bucket] : colors[0];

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
