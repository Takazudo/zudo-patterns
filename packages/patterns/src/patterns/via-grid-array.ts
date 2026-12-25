import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'ringRatio',
    label: 'Ring Ratio',
    min: 0.2,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.35,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'holeRatio',
    label: 'Hole Ratio',
    min: 0.1,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.45,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Via Grid Array — a regular grid of plated through-hole vias: each is an annular
 * copper ring with a drilled centre hole, as seen on a densely-via'd PCB.
 */
// scheme-mode: semantic — bg + via-ring colors from fg pool
export const viaGridArray: PatternGenerator = {
  name: 'via-grid-array',
  displayName: 'Via Grid Array',
  description: 'Regular grid of annular PCB vias with drilled centre holes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ringRatio = getParam(options, paramDefs, 'ringRatio');
    const holeRatio = getParam(options, paramDefs, 'holeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const ringR = cell * ringRatio;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;

        const ci = Math.floor(rand() * fgColors.length);
        const color = fgColors[ci % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Copper annular ring.
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.fill();

        // Drilled hole — paint with background color so it shows through, darkened rim.
        ctx.fillStyle = darken(bg, 0.1);
        ctx.beginPath();
        ctx.arc(cx, cy, ringR * holeRatio, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
