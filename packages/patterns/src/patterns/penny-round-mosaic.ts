import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'pennySize',
    label: 'Penny Diameter',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'gap',
    label: 'Grout Gap',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
];

/**
 * Penny-round mosaic — small circular "penny" tiles laid in offset rows on a
 * grout background, the classic bathroom-floor penny tile. Each disc carries a
 * per-tile tint plus a soft top-left highlight so the rounds read as glazed
 * ceramic dots. Rows are brick-offset by half a tile.
 */
// scheme-mode: semantic — bg = grout, fgColors = penny tints
export const pennyRoundMosaic: PatternGenerator = {
  name: 'penny-round-mosaic',
  displayName: 'Penny Round Mosaic',
  description: 'Offset rows of small circular glazed penny tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const diameter = Math.max(6, getParam(options, paramDefs, 'pennySize') / granularity);
    const gap = getParam(options, paramDefs, 'gap');

    // Cell pitch includes the grout gap; radius is the disc within it.
    const cell = diameter * (1 + gap);
    const radius = diameter / 2;

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * cell + oy + radius;
      const rowOffset = row % 2 === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox - rowOffset + radius;
        const tint = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        // Disc body.
        ctx.fillStyle = darken(base, 0.82 + tint * 0.28);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        // Soft glazed highlight, top-left.
        ctx.fillStyle = lighten(base, 0.4);
        ctx.beginPath();
        ctx.arc(cx - radius * 0.3, cy - radius * 0.3, radius * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
