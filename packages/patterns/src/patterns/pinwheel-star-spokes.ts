import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'spokeCount',
    label: 'Spokes',
    min: 5,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Pinwheel star spokes — each cell holds a swept "pinwheel" star whose
 * triangular blades all skew the same rotational direction, giving a spinning
 * look. A random per-cell rotation offset seeds variety.
 */
// scheme-mode: semantic — bg + blade fills from fg pool
export const pinwheelStarSpokes: PatternGenerator = {
  name: 'pinwheel-star-spokes',
  displayName: 'Pinwheel Star Spokes',
  description: 'Grid of pinwheel stars with skewed triangular blades',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const spokeCount = getParam(options, paramDefs, 'spokeCount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const r = cell * 0.46;
    const hub = r * 0.22;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const step = (2 * Math.PI) / spokeCount;
    const skew = step * 0.55;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const baseRot = rand() * Math.PI * 2;
        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        for (let s = 0; s < spokeCount; s++) {
          const a = baseRot + s * step;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * hub, cy + Math.sin(a) * hub);
          ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
          ctx.lineTo(cx + Math.cos(a + skew) * hub, cy + Math.sin(a + skew) * hub);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
