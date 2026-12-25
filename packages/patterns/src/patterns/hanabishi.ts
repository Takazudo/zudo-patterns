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
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  {
    // Petal radius of the inner four-petal flower relative to the diamond half.
    key: 'petalSize',
    label: 'Petal Size',
    type: 'slider',
    min: 0.25,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Hanabishi (floral diamond) — a diamond lattice where each lozenge frames a
 * four-petal flower (cross of arcs) at its center. The diamond outlines tile
 * edge-to-edge; the petal motif sits inside. Stroke-only outlines + petals.
 */
// scheme-mode: semantic — bg fill + diamond + flower strokes cycled from fg pool
export const hanabishi: PatternGenerator = {
  name: 'hanabishi',
  displayName: 'Hanabishi',
  description: 'Floral-diamond lattice with a four-petal flower inside each lozenge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const petalSize = getParam(options, paramDefs, 'petalSize');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const hw = (Math.max(width, height) / 9) / granularity; // diamond half-width
    const hh = hw * 1.25; // slightly elongated diamond
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, hw * 0.04);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const stepX = hw * 2;
    const stepY = hh * 2;
    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // stepX and stepY differ, so compute each axis offset independently.
    const { ox: gridOx } = centeredGridOrigin(width, height, stepX);
    const { oy: gridOy } = centeredGridOrigin(width, height, stepY);

    const petalR = Math.min(hw, hh) * petalSize;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * stepX + gridOx;
        const cy = row * stepY + gridOy;

        if (cx + hw < 0 || cx - hw > width || cy + hh < 0 || cy - hh > height) {
          idx++;
          continue;
        }

        // Diamond outline.
        ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.stroke();

        // Four-petal flower: four arcs whose centers sit at the cardinal offsets.
        ctx.strokeStyle = fgColors[wrapIndex(idx + 1 + colorOffset, fgColors.length)];
        const d = petalR; // petal-center offset from flower center
        const dirs: Array<[number, number]> = [
          [0, -d],
          [d, 0],
          [0, d],
          [-d, 0],
        ];
        for (const [ox, oy] of dirs) {
          ctx.beginPath();
          ctx.arc(cx + ox, cy + oy, petalR, 0, Math.PI * 2);
          ctx.stroke();
        }

        idx++;
      }
    }
  },
};
