import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales sprinkle length/width.
  granularityParam(),
  {
    // Sprinkle length as fraction of cell size (sprinkles.ts:43).
    key: 'lengthRatio',
    label: 'Length',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Stroke thickness as fraction of cell size (sprinkles.ts:44).
    key: 'thickness',
    label: 'Thickness',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    // Position jitter strength as fraction of cell size (sprinkles.ts:53-54).
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
  {
    // Length wobble spread — how much per-stroke length can vary (sprinkles.ts:56).
    // Stroke length = lengthRatio * (0.6 + rand() * lengthVariety).
    key: 'lengthVariety',
    label: 'Length Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
];

/**
 * Sprinkles: short rounded-cap strokes scattered at random angles across a
 * jittered grid, like dessert sprinkles (jimmies). Each stroke takes a random
 * foreground color.
 */
// scheme-mode: semantic — bg + sprinkle strokes from fg pool
export const sprinkles: PatternGenerator = {
  name: 'sprinkles',
  displayName: 'Sprinkles',
  description: 'Short rotated rounded strokes scattered like dessert sprinkles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const lengthRatio = getParam(options, paramDefs, 'lengthRatio');
    const thickness = getParam(options, paramDefs, 'thickness');
    const scatter = getParam(options, paramDefs, 'scatter');
    const lengthVariety = getParam(options, paramDefs, 'lengthVariety');

    const cell = (16 / Math.sqrt(density)) * granularity;
    const baseLen = cell * lengthRatio;
    const strokeW = Math.max(1, cell * thickness);

    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * scatter;
        const jy = (rand() - 0.5) * cell * scatter;
        const angle = rand() * Math.PI * 2;
        // Wobble min is fixed at 0.6; lengthVariety is the spread (was 0.8).
        const lenWobble = 0.6 + rand() * lengthVariety;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        const half = (baseLen * lenWobble) / 2;

        const dx = Math.cos(angle) * half;
        const dy = Math.sin(angle) * half;

        const maxReach = half + strokeW;
        if (cx < -maxReach || cx > width + maxReach || cy < -maxReach || cy > height + maxReach) continue;
        if (half < 0.5) continue;

        ctx.strokeStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.lineWidth = strokeW;
        ctx.beginPath();
        ctx.moveTo(cx - dx, cy - dy);
        ctx.lineTo(cx + dx, cy + dy);
        ctx.stroke();
      }
    }
  },
};
