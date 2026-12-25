import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    // Triangle scale within each cell relative to the hex spacing.
    key: 'triScale',
    label: 'Weave Scale',
    type: 'slider',
    min: 0.6,
    max: 1.1,
    step: 0.05,
    defaultValue: 1,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Kagome — woven-bamboo trihexagonal lattice. Up- and down-pointing triangles
 * interlace into the Star-of-David weave with hexagonal holes characteristic of
 * a kagome basket. Stroke-only triangle outlines, colors cycled per cell.
 */
// scheme-mode: semantic — bg fill + interlaced triangle strokes cycled from fg pool
export const kagome: PatternGenerator = {
  name: 'kagome',
  displayName: 'Kagome',
  description: 'An open lattice of interlocking triangles and hexagons, like the woven-bamboo kagome basketwork it is named after',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const triScale = getParam(options, paramDefs, 'triScale');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const s = ((Math.max(width, height) / 9) / granularity) * triScale; // triangle side
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, s * 0.04);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const h = (s * Math.sqrt(3)) / 2; // triangle height
    // Each lattice cell is a horizontal pair: an up triangle and a down triangle
    // sharing an edge. Cells tile on a triangular grid.
    const stepX = s;
    const stepY = h;

    // Anchor the triangular lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (stepX) ≠ Y-pitch (stepY) → per-axis call.
    // The per-row half-side interlace offset is preserved on top of the centered origin.
    // At granularity=1 the offsets vanish (identity-at-1).
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    const upTri = (cx: number, by: number): void => {
      ctx.beginPath();
      ctx.moveTo(cx, by - h);
      ctx.lineTo(cx + s / 2, by);
      ctx.lineTo(cx - s / 2, by);
      ctx.closePath();
      ctx.stroke();
    };
    const downTri = (cx: number, ty: number): void => {
      ctx.beginPath();
      ctx.moveTo(cx, ty + h);
      ctx.lineTo(cx + s / 2, ty);
      ctx.lineTo(cx - s / 2, ty);
      ctx.closePath();
      ctx.stroke();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      const y = row * stepY + oy;
      // Offset alternate rows by half a side for the trihexagonal interlace.
      const rowOffset = row % 2 === 0 ? 0 : s / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * stepX + rowOffset + ox;

        if (cx + s < 0 || cx - s > width || y + h < 0 || y - h > height) {
          idx++;
          continue;
        }

        ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        upTri(cx, y + h);
        ctx.strokeStyle = fgColors[wrapIndex(idx + 1 + colorOffset, fgColors.length)];
        downTri(cx + s / 2, y);

        idx++;
      }
    }
  },
};
