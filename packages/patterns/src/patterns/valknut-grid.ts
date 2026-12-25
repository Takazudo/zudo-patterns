import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Motif Size (Granularity)' }),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.04,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    key: 'spread',
    label: 'Triangle Spread',
    type: 'slider',
    min: 0.1,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.2,
  },
];

/**
 * Valknut Grid — interlocking-triangle valknut motifs in a grid. Each tile
 * draws the three interlinked triangles of the Norse valknut (Borromean
 * arrangement) with a bg-gap halo to give the woven over-under appearance.
 */
// scheme-mode: semantic — bg + valknut triangle strokes from fg pool
export const valknutGrid: PatternGenerator = {
  name: 'valknut-grid',
  displayName: 'Valknut Grid',
  description: 'Interlocking-triangle Norse valknut motifs in a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strokeFactor = getParam(options, paramDefs, 'strokeWidth');
    const spread = getParam(options, paramDefs, 'spread');

    const tile = Math.max(12, (Math.max(width, height) / 5) / granularity);
    const radius = tile * 0.42;
    const strokeWidth = Math.max(1, tile * strokeFactor);
    const haloWidth = strokeWidth + Math.max(2, strokeWidth);
    const offset = tile * spread;

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // returns the 3 vertices of an upright equilateral triangle centred at (0,0)
    const triPts = (cx: number, cy: number, rot: number): [number, number][] =>
      [0, 1, 2].map((k) => {
        const a = rot - Math.PI / 2 + (k * 2 * Math.PI) / 3;
        return [cx + Math.cos(a) * radius, cy + Math.sin(a) * radius] as [number, number];
      });

    const strokeTri = (pts: [number, number][]): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.closePath();
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2 + ox;
        const cy = row * tile + tile / 2 + oy;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -tile || cx > width + tile || cy < -tile || cy > height + tile) continue;

        // three triangles offset around the centre forming the valknut
        const centres: [number, number][] = [
          [cx, cy - offset],
          [cx - offset * 0.87, cy + offset * 0.5],
          [cx + offset * 0.87, cy + offset * 0.5],
        ];
        const color = fgColors[wrapIndex(colorIdx, fgColors.length)];

        // pass 0: bg halo to carve woven gaps, pass 1: colored outline
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < 3; i++) {
            if (pass === 0) {
              ctx.strokeStyle = bg;
              ctx.lineWidth = haloWidth;
            } else {
              ctx.strokeStyle = i === 1 ? darken(color, 0.25) : color;
              ctx.lineWidth = strokeWidth;
            }
            strokeTri(triPts(centres[i][0], centres[i][1], 0));
          }
        }
      }
    }
  },
};
