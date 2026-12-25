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
    key: 'lobeRatio',
    label: 'Lobe Size',
    min: 0.18,
    max: 0.34,
    step: 0.01,
    defaultValue: 0.26,
  },
  granularityParam(),
];

/**
 * Quatrefoil clover tiling — four-lobed Gothic quatrefoils on a grid.
 * Each motif is four overlapping circles arranged in a plus, forming the
 * familiar clover/quatrefoil silhouette. One palette color per motif.
 */
// scheme-mode: semantic — bg + quatrefoil fills from fg pool
export const quatrefoilCloverTiling: PatternGenerator = {
  name: 'quatrefoil-clover-tiling',
  displayName: 'Quatrefoil Clover Tiling',
  description: 'Grid of four-lobed Gothic quatrefoils built from overlapping circles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lobeRatio = getParam(options, paramDefs, 'lobeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const lobe = cell * lobeRatio;
    const offset = lobe * 0.85;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        // four lobes in a plus arrangement + a center circle to fuse them
        const centers: [number, number][] = [
          [cx, cy - offset],
          [cx, cy + offset],
          [cx - offset, cy],
          [cx + offset, cy],
        ];
        for (const [lx, ly] of centers) {
          ctx.beginPath();
          ctx.arc(lx, ly, lobe, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, lobe * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
