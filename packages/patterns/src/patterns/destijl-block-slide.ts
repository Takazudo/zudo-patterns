/**
 * destijl-block-slide — De Stijl (Mondrian) grid of colored blocks separated by
 * thick lines, sliding horizontally row by row (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * A De Stijl composition: rectangular color fields divided by thick separator
 * lines. A host-resolved `slidePhase` shifts each row horizontally by a
 * per-row amount, so the blocks slide past each other like a Mondrian on rails.
 * The shader contains NO time math.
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

const PATTERN_NAME = 'destijl-block-slide';

const PALETTE_SIZE = 8;
const BASE_CELL = 96;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved horizontal slide (pixels). Default 0 = static.
  {
    type: 'slider',
    key: 'slidePhase',
    label: 'Slide Phase',
    min: -400,
    max: 400,
    step: 1,
    defaultValue: 0,
  },
  // Separator line thickness in pixels. Default 6.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 20,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps slidePhase across one full cell width per 4s
 * loop (depth = BASE_CELL). Since the grid is periodic at the cell width, an
 * integer cell-width slide returns the composition to itself at the loop seam
 * (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_CELL],
  },
};

// scheme-mode: indexed — blocks cycle through palette[1..7]; lines = palette[0]
export const destijlBlockSlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'De Stijl Block Slide',
  description: 'Mondrian-style color blocks with thick lines sliding row by row',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a couple of comparisons per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./destijl-block-slide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');

      const cell = BASE_CELL / granularity;
      return {
        u_cell: cell,
        u_lineWidth: lineWidth,
        u_slidePhase: slidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const slidePhase = getParam(options, paramDefs, 'slidePhase');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const line = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const halfLine = lineWidth * 0.5;

    for (let y = 0; y < height; y++) {
      const ri = Math.floor(y / cell);
      // Per-row horizontal slide (alternating direction), seed-independent.
      const dir = ri % 2 === 0 ? 1 : -1;
      const rowShift = slidePhase * dir;
      for (let x = 0; x < width; x++) {
        const sx = x + rowShift;
        const ci = Math.floor(sx / cell);

        // Distance to nearest grid line in each axis.
        const inX = sx - ci * cell;
        const inY = y - ri * cell;
        const onLine =
          inX < halfLine ||
          inX > cell - halfLine ||
          inY < halfLine ||
          inY > cell - halfLine;

        const colorIdx = (((((ci * 5 + ri * 3) % 7) + 7) % 7)) + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (onLine) {
          r = line[0];
          g = line[1];
          b = line[2];
        } else {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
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
