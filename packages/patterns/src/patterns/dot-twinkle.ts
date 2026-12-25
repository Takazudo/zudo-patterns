import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.32,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * dot-twinkle — a scattered field of dots that fade their brightness in and out
 * on individually staggered phases, like a slow-twinkling star field. Each dot
 * gets a fixed per-cell phase offset (derived structurally from rand at setup),
 * so the whole grid never blinks in unison — there is always a shimmering mix of
 * bright and dim dots.
 *
 * Motion: every dot's brightness is `sin(twinkleCycles·loopPhase + offset)`,
 * advancing an integer number of cycles over the 4s loop (seamless). Distinct
 * from a size pulse — the GRID GEOMETRY is fixed; only opacity/brightness moves.
 */
// scheme-mode: indexed — each cell picks a fixed fgColor, twinkling toward bg
export const dotTwinkle: PatternGenerator = {
  name: 'dot-twinkle',
  displayName: 'Dot Twinkle',
  description: 'A scattered dot field where each dot fades its brightness in and out on its own staggered phase, shimmering like a slow-twinkling star field',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rand = options.rand;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(4, getParam(options, paramDefs, 'cellSize') / granularity);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const r = cell * dotSize;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // rand is STRUCTURAL only: a fixed-count loop assigns each cell a stable
    // phase offset + color index up front. Count is independent of timeSec.
    const total = (rows + 2) * (cols + 2);
    const offsets: number[] = new Array(total);
    const colorIdx: number[] = new Array(total);
    for (let i = 0; i < total; i++) {
      offsets[i] = rand() * Math.PI * 2;
      colorIdx[i] = Math.floor(rand() * palette.length);
    }

    let i = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = col * cell + ox + cell / 2;
        const py = row * cell + oy + cell / 2;
        const brightness = 0.5 + 0.5 * Math.sin(phase + offsets[i]);
        // Fade between bg (dim) and the cell's fixed color (bright).
        ctx.fillStyle = lerpColor(bg, palette[colorIdx[i]], 0.15 + 0.85 * brightness);
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
        i++;
      }
    }
  },
};
