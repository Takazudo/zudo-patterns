import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'outerRatio',
    label: 'Outer Ring Ratio',
    min: 0.4,
    max: 0.95,
    step: 0.02,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Ring Thickness',
    min: 0.08,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'fillChance',
    label: 'Filled Center Chance',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.25,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Ring Donut Grid — a grid of hollow donut rings (stroked circles); a fraction
 * of cells get a small solid center dot for visual rhythm.
 */
// scheme-mode: semantic — bg + donut rings from fg pool
export const ringDonutGrid: PatternGenerator = {
  name: 'ring-donut-grid',
  displayName: 'Ring Donut Grid',
  description: 'Grid of hollow donut rings with occasional filled centers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const outerRatio = getParam(options, paramDefs, 'outerRatio');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fillChance = getParam(options, paramDefs, 'fillChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const outerR = (cell * outerRatio) / 2;
    const lineW = Math.max(0.75, cell * thickness);

    // Guaranteed central ring.
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineW;
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, outerR), 0, Math.PI * 2);
    ctx.stroke();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const colorPick = rand();
        const centerPick = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (outerR < 0.6) continue;

        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;
        ctx.strokeStyle = fgColors[idx];
        ctx.lineWidth = lineW;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.stroke();

        if (centerPick < fillChance) {
          ctx.fillStyle = fgColors[(idx + 1) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(0.5, outerR * 0.3), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
