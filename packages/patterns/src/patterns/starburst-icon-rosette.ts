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
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'rays',
    label: 'Ray Count',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'innerRatio',
    label: 'Inner Radius',
    min: 0.3,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Starburst icon rosette — many-rayed burst icons on a grid.
 * Each icon is a high-count star (sun/burst) whose ray count and inner
 * radius are tunable, with a small filled hub circle at center.
 */
// scheme-mode: semantic — bg + burst fills from fg pool
export const starburstIconRosette: PatternGenerator = {
  name: 'starburst-icon-rosette',
  displayName: 'Starburst Icon Rosette',
  description: 'Grid of many-rayed starburst icons with a filled center hub',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const rays = Math.round(getParam(options, paramDefs, 'rays'));
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const outer = cell * 0.46;
    const inner = outer * innerRatio;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        const rot = rand() * (Math.PI / rays);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        ctx.beginPath();
        const verts = rays * 2;
        for (let p = 0; p < verts; p++) {
          const r = p % 2 === 0 ? outer : inner;
          const ang = rot + (p * Math.PI) / rays;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        // center hub
        ctx.beginPath();
        ctx.arc(cx, cy, outer * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
