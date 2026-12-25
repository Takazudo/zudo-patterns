import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Strips Across',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'stripRatio',
    label: 'Strip Width Ratio',
    min: 0.4,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'overUnderShade',
    label: 'Over/Under Shade',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
    advanced: true,
  },
];

/**
 * Woven lattice strips — horizontal and vertical strips interlaced in an over-under
 * basket weave. At each crossing the strip drawn last (and shaded) sits "on top",
 * giving a woven lattice. Strips drawn unconditionally across the field.
 */
// scheme-mode: semantic
export const wovenLatticeStrips: PatternGenerator = {
  name: 'woven-lattice-strips',
  displayName: 'Woven Lattice Strips',
  description: 'Interlaced horizontal and vertical strips in an over-under woven lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const stripRatio = getParam(options, paramDefs, 'stripRatio');
    const overUnderShade = getParam(options, paramDefs, 'overUnderShade');

    const cell = Math.max(width, height) / (divisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for warp vs weft strip colors.
    const pick = Math.floor(rand() * fgColors.length);
    const warpColor = fgColors[pick % fgColors.length];
    const weftColor = fgColors[(pick + 1) % fgColors.length] ?? warpColor;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const stripW = cell * stripRatio;
    const gap = (cell - stripW) / 2;

    // Draw all horizontal strips, then all vertical strips. At each cell the parity
    // of (row+col) decides which goes on top, painted in a second over-pass.
    ctx.fillStyle = weftColor;
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy + gap;
      if (y > height || y + stripW < 0) continue;
      ctx.fillRect(0, y, width, stripW);
    }
    ctx.fillStyle = warpColor;
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox + gap;
      if (x > width || x + stripW < 0) continue;
      ctx.fillRect(x, 0, stripW, height);
    }

    // Over-pass: re-paint the "on top" crossing cell for the under strip so the
    // weave alternates. Shaded to read as depth.
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const onTopIsWarp = ((r + c) & 1) === 0;
        const x = c * cell + ox + gap;
        const y = r * cell + oy + gap;
        if (x > width || y > height || x + stripW < 0 || y + stripW < 0) continue;
        if (onTopIsWarp) {
          ctx.fillStyle = darken(warpColor, 1 - overUnderShade);
          ctx.fillRect(x, r * cell + oy, stripW, cell);
        } else {
          ctx.fillStyle = darken(weftColor, 1 - overUnderShade);
          ctx.fillRect(c * cell + ox, y, cell, stripW);
        }
      }
    }
  },
};
