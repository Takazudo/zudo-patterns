import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Scallops Across',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Scallop Rows',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'Cascade Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * scallop-cascade — a fish-scale grid of half-disc scallops where each row marches
 * sideways one notch faster than the row above, so a diagonal cascade ripples down
 * the field as rows slide past one another.
 *
 * Motion: row r is offset horizontally by `phase·(r+1)`, with `phase` running
 * integer march cycles over the 4s loop, so every row returns to its start at
 * t=4s (seamless). rand only sets scallop colours.
 */
// scheme-mode: indexed — scallop rows cycle through fgColors by row index
export const scallopCascade: PatternGenerator = {
  name: 'scallop-cascade',
  displayName: 'Scallop Cascade',
  description: 'A fish-scale grid of scallops where each row marches sideways faster than the one above, rippling a diagonal cascade down the field',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (smaller) scallops into the same area.
    const nCols = Math.max(2, Math.round(cols * granularity));
    const nRows = Math.max(2, Math.round(rows * granularity));
    const phase = loopPhase(options.timeSec, 4, marchCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / nCols;
    const rowH = height / nRows;
    const r = Math.max(cellW, rowH) * 0.62;

    // Top-down so lower rows overlap the upper ones (fish-scale layering).
    for (let row = 0; row <= nRows; row++) {
      // Each lower row drifts faster — the cascade is the per-row phase gradient.
      const slide = ((phase * (row + 1)) / (Math.PI * 2)) * cellW;
      const cy = row * rowH;
      ctx.fillStyle = palette[row % palette.length];
      for (let col = -1; col <= nCols + 1; col++) {
        const cx = col * cellW + cellW / 2 + (slide % cellW);
        ctx.beginPath();
        ctx.moveTo(cx - r, cy);
        ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
