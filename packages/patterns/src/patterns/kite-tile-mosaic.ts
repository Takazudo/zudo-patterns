import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * Kite tiling — each grid cell is filled by four kite quadrilaterals
 * meeting at the cell center, a pinwheel of kites. Each kite takes its
 * own foreground color for a mosaic look.
 */
// scheme-mode: semantic — bg + kite fills from fg pool
export const kiteTileMosaic: PatternGenerator = {
  name: 'kite-tile-mosaic',
  displayName: 'Kite Tile Mosaic',
  description: 'Grid cells filled by four kite quads meeting at the center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;
    const h = cell / 2;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + h + ox;
        const cy = row * cell + h + oy;

        // Four kites: top, right, bottom, left — each is center → edge-mid → corner → next-edge-mid.
        const corners = [
          [cx - h, cy - h],
          [cx + h, cy - h],
          [cx + h, cy + h],
          [cx - h, cy + h],
        ];
        const edges = [
          [cx, cy - h],
          [cx + h, cy],
          [cx, cy + h],
          [cx - h, cy],
        ];

        for (let k = 0; k < 4; k++) {
          const idx = Math.floor(rand() * fgColors.length);
          ctx.fillStyle = fgColors[(idx + k) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(edges[k][0], edges[k][1]);
          ctx.lineTo(corners[k][0], corners[k][1]);
          ctx.lineTo(edges[(k + 1) % 4][0], edges[(k + 1) % 4][1]);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
