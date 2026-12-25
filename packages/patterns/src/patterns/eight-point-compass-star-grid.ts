import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'innerRatio',
    label: 'Inner Radius',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Eight-point compass star grid — each cell holds one 8-pointed star
 * (alternating long/short rays around a center), drawn as a filled polygon.
 */
// scheme-mode: semantic — bg + star fills from fg pool
export const eightPointCompassStarGrid: PatternGenerator = {
  name: 'eight-point-compass-star-grid',
  displayName: 'Eight Point Compass Star Grid',
  description: 'Lattice of eight-pointed compass stars with alternating ray lengths',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const outer = cell * 0.46;
    const inner = outer * innerRatio;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const points = 8;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const r = i % 2 === 0 ? outer : inner;
          const a = (Math.PI * i) / points - Math.PI / 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
