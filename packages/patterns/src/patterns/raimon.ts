import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    // Number of inward turns of the thunder spiral (more = tighter fret).
    key: 'turns',
    label: 'Spiral Turns',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Raimon (thunder fret) — Greek-key / square-spiral fret arranged in a grid.
 * Each cell carries a square spiral that winds inward; alternate cells mirror
 * their winding so the frets chain into the continuous rai-mon band. Stroke-only.
 */
// scheme-mode: semantic — bg fill + square-spiral fret strokes cycled from fg pool
export const raimon: PatternGenerator = {
  name: 'raimon',
  displayName: 'Raimon',
  description: 'Greek-key / thunder square-spiral fret arranged in a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const turns = Math.max(2, Math.round(getParam(options, paramDefs, 'turns')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const cell = (Math.max(width, height) / 7) / granularity;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.025);

    ctx.lineWidth = lw;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const gap = cell / (turns * 2 + 1); // spacing between spiral arms

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Draw a square spiral inside the cell [x0,y0]..[x0+cell,y0+cell].
    const spiral = (x0: number, y0: number, mirror: boolean): void => {
      ctx.beginPath();
      // Start near the cell corner and wind inward. Each loop shrinks the bounds.
      let left = x0 + gap;
      let right = x0 + cell - gap;
      let top = y0 + gap;
      let bottom = y0 + cell - gap;
      // Mirror flips horizontally for the alternating-cell chain.
      const sx = (xx: number): number => (mirror ? x0 + cell - (xx - x0) : xx);

      let started = false;
      for (let t = 0; t < turns; t++) {
        const pts: Array<[number, number]> = [
          [left, bottom],
          [left, top],
          [right, top],
          [right, bottom - gap],
        ];
        for (const [px, py] of pts) {
          const X = sx(px);
          if (!started) {
            ctx.moveTo(X, py);
            started = true;
          } else {
            ctx.lineTo(X, py);
          }
        }
        left += gap;
        right -= gap;
        top += gap;
        bottom -= gap;
        if (right - left < gap || bottom - top < gap) break;
      }
      ctx.stroke();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;

        if (x0 + cell < 0 || x0 > width || y0 + cell < 0 || y0 > height) {
          idx++;
          continue;
        }

        ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        spiral(x0, y0, (col + row) % 2 === 1);

        idx++;
      }
    }
  },
};
