import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 26,
    max: 100,
    step: 1,
    defaultValue: 54,
  },
  {
    key: 'discRatio',
    label: 'Disc Size',
    type: 'slider',
    min: 0.3,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.42,
  },
  {
    key: 'shiftRatio',
    label: 'Crescent Shift',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.45,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Eclipse Crescent Disc Grid — a grid of solar-eclipse crescents. Each cell
 * draws a filled disc, then overlays a background-colored disc offset by a
 * seeded angle, carving out a crescent moon.
 */
// scheme-mode: semantic — bg + crescent fills from fg pool
export const eclipseCrescentDiscGrid: PatternGenerator = {
  name: 'eclipse-crescent-disc-grid',
  displayName: 'Eclipse Crescent Disc Grid',
  description: 'Grid of eclipse crescents carved by offset overlay discs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const discRatio = getParam(options, paramDefs, 'discRatio');
    const shiftRatio = getParam(options, paramDefs, 'shiftRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const radius = cell * discRatio;
    const shift = radius * shiftRatio;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const angle = rand() * Math.PI * 2;

        // Full disc.
        ctx.fillStyle = fgColors[offset % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Background-colored overlay disc carves the crescent.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(angle) * shift, cy + Math.sin(angle) * shift, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
