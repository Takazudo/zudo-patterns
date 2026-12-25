/**
 * subway-course-shift-marquee.ts — subway-tile courses that scroll horizontally
 * in alternating directions like a marquee (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each tile course offsets by the modulatable `shiftPhase`; odd and even rows
 * scroll opposite ways, so the wall reads as interleaving marquees of subway
 * tiles. Grout gaps render the background. NO time math in the shader.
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

const PATTERN_NAME = 'subway-course-shift-marquee';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'brickScale',
    label: 'Course Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'aspect',
    label: 'Tile Aspect',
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
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 shifts shiftPhase by exactly one cell per 4s loop —
 * seamless because a 1-cell shift maps each tile onto its neighbor (integer
 * rate, fract-wrapping coordinate).
 */
const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — tiles use palette[1..7], grout is palette[0]
export const subwayCourseShiftMarquee: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Subway Course Shift Marquee',
  description: 'Subway-tile courses scrolling horizontally in alternating directions',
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
    loadFragSource: () => import('./subway-course-shift-marquee.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
      const brickScale = getParam(options, paramDefs, 'brickScale');
      const aspect = getParam(options, paramDefs, 'aspect');
      const groutWidth = getParam(options, paramDefs, 'groutWidth');
      return {
        u_shiftPhase: shiftPhase,
        u_brickScale: brickScale * granularity,
        u_aspect: aspect,
        u_groutWidth: groutWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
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
      const dir = (((row % 2) + 2) % 2) < 0.5 ? 1 : -1;
      const shift = shiftPhase * dir * cellW;
      const fy = (y / cellH) - Math.floor(y / cellH);
      for (let x = 0; x < width; x++) {
        const u = (x + shift) / cellW;
        const col = Math.floor(u);
        const fx = u - Math.floor(u);
        const grout = fx < groutWidth || fy < groutWidth;

        const bucket = ((((row * 3 + col) % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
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
