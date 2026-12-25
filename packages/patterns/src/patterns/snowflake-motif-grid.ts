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
    key: 'branchRatio',
    label: 'Branch Length',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * Snowflake motif grid — six-armed crystalline snowflakes on a regular grid.
 * Each motif draws six main spokes plus paired side-branches per spoke,
 * giving the classic dendrite look. Strokes scale with the cell size.
 */
// scheme-mode: semantic — bg + snowflake strokes from fg pool
export const snowflakeMotifGrid: PatternGenerator = {
  name: 'snowflake-motif-grid',
  displayName: 'Snowflake Motif Grid',
  description: 'Grid of six-armed crystalline snowflakes with paired side branches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const branchRatio = getParam(options, paramDefs, 'branchRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const radius = cell * 0.42;
    const branch = radius * branchRatio;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, cell * 0.04);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
        ctx.beginPath();
        for (let s = 0; s < 6; s++) {
          const ang = (s * Math.PI * 2) / 6;
          const ex = cx + Math.cos(ang) * radius;
          const ey = cy + Math.sin(ang) * radius;
          ctx.moveTo(cx, cy);
          ctx.lineTo(ex, ey);
          // paired side-branches at 2/3 along the spoke
          const bx = cx + Math.cos(ang) * radius * 0.66;
          const by = cy + Math.sin(ang) * radius * 0.66;
          for (const sign of [-1, 1]) {
            const ba = ang + sign * (Math.PI / 4);
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + Math.cos(ba) * branch, by + Math.sin(ba) * branch);
          }
        }
        ctx.stroke();
      }
    }
  },
};
