import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales the shell radius (and thus row/col spacing).
  granularityParam(),
  // [rng-choice] Per-row color rotation offset into fg pool.
  colorOffsetParam(),
  {
    // [hardcoded-const] Stroke width as a fraction of the shell radius (was 0.09).
    key: 'strokeRatio',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.03,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.09,
    advanced: true,
  },
  {
    // [hardcoded-const] Row step as a fraction of radius controlling scallop overlap (was 1.0).
    key: 'rowOverlap',
    label: 'Row Overlap',
    type: 'slider',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 1.0,
    advanced: true,
  },
];

const BASE_RADIUS = 30;

/**
 * Clamshell Outline — overlapping half-circle OUTLINE arcs in offset rows. Only
 * the arc strokes are drawn (no fill), so the overlaps read as a clean scalloped
 * lattice. Deliberately simple half-circle outlines — NOT the seven-treasures
 * petal motif (shippo).
 */
// scheme-mode: semantic — bg from palette[0]; arc outlines cycle the fg pool
export const clamshellOutline: PatternGenerator = {
  name: 'clamshell-outline',
  displayName: 'Clamshell Outline',
  description: 'Overlapping half-circle outline arcs forming a clean scallop lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = Math.max(8, BASE_RADIUS * granularity);
    const strokeRatio = getParam(options, paramDefs, 'strokeRatio');
    const rowOverlapFactor = getParam(options, paramDefs, 'rowOverlap');
    const rowStep = radius * rowOverlapFactor;
    const colStep = radius * 2;
    const lineWidth = Math.max(1.5, radius * strokeRatio);

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row alternating radius shift is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    ctx.lineWidth = lineWidth;

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      const xShift = (row & 1) ? radius : 0;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.strokeStyle = color;
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox + xShift;
        if (cx + radius < 0 || cx - radius > width) continue;
        ctx.beginPath();
        // Upper half-circle outline only — overlapping rows form the scallops.
        ctx.arc(cx, cy, radius, Math.PI, 2 * Math.PI);
        ctx.stroke();
      }
    }
  },
};
