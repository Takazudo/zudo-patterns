/**
 * brick-hue-rotate-wall.ts — running-bond brick wall whose bricks cycle through
 * the foreground palette (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each brick's color is a palette bucket of (row + col); the modulatable
 * `huePhase` slider scrolls that bucket so the whole wall cycles hue. Grout
 * gaps render the background. NO time math in the shader — `huePhase` is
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

const PATTERN_NAME = 'brick-hue-rotate-wall';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1; // palette[1..7]

const paramDefs: ParamDef[] = [
  // Motion carrier — modulatable phase, default 0 (neutral = static).
  {
    type: 'slider',
    key: 'huePhase',
    label: 'Hue Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders — seedRandomize:false (0 PRNG draws), not modulatable.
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
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  // B-type granularity — folds into the brick count (lint scans generate()).
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls huePhase by exactly FG_COUNT (one full palette
 * cycle) per 4s loop — seamless because the sawtooth wraps at the cycle
 * boundary and the rate is an integer.
 */
const defaultModulations: Record<string, ParamModulation> = {
  huePhase: {
    paramKey: 'huePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — bricks cycle through palette[1..7], grout is palette[0]
export const brickHueRotateWall: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Brick Hue Rotate Wall',
  description: 'Running-bond brick wall whose bricks cycle through the palette',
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
    loadFragSource: () => import('./brick-hue-rotate-wall.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const huePhase = getParam(options, paramDefs, 'huePhase');
      const brickScale = getParam(options, paramDefs, 'brickScale');
      const aspect = getParam(options, paramDefs, 'aspect');
      const groutWidth = getParam(options, paramDefs, 'groutWidth');
      return {
        u_huePhase: huePhase,
        u_brickScale: brickScale * granularity,
        u_aspect: aspect,
        u_groutWidth: groutWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const huePhase = getParam(options, paramDefs, 'huePhase');
    const brickScale = getParam(options, paramDefs, 'brickScale') * granularity;
    const aspect = getParam(options, paramDefs, 'aspect');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cellH = shortEdge / brickScale;
    const cellW = cellH * aspect;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cellH);
      const shift = (((row % 2) + 2) % 2) * 0.5 * cellW;
      const fy = (y / cellH) - Math.floor(y / cellH);
      for (let x = 0; x < width; x++) {
        const col = Math.floor((x + shift) / cellW);
        const fx = ((x + shift) / cellW) - Math.floor((x + shift) / cellW);
        const grout = fx < groutWidth || fy < groutWidth;

        let cr: number, cg: number, cb: number;
        if (grout) {
          [cr, cg, cb] = colors[0];
        } else {
          const band = row + col + huePhase;
          const bucketRaw = Math.floor(band);
          const bucket = (((bucketRaw % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
          [cr, cg, cb] = colors[bucket];
        }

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
