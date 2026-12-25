import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'borderInset',
    label: 'Tile Border Inset',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'grayMix',
    label: 'Gray Tile Mix',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * Balinese Poleng — the sacred checkerboard cloth wrapped around temple
 * guardians: alternating light/dark squares (saput poleng), with occasional
 * gray "rwa bhineda" tiles and an inset border framing every square.
 */
// scheme-mode: minimal-2 — alternating two-tone checker from fg pool
export const balinesePoleng: PatternGenerator = {
  name: 'balinese-poleng',
  displayName: 'Balinese Poleng',
  description: 'Sacred alternating checker cloth with inset-bordered tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const borderInset = getParam(options, paramDefs, 'borderInset');
    const grayMix = getParam(options, paramDefs, 'grayMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dark = fgColors[0 % fgColors.length];
    const light = fgColors[1 % fgColors.length];
    const gray = fgColors[2 % fgColors.length];
    const inset = cell * borderInset;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const roll = rand();
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const even = (((row + col) % 2) + 2) % 2 === 0;
        let fill = even ? dark : light;
        if (roll < grayMix) fill = gray;

        // Border frame
        ctx.fillStyle = withAlpha(even ? light : dark, 0.5);
        ctx.fillRect(x0, y0, cell, cell);
        // Inner tile
        ctx.fillStyle = fill;
        ctx.fillRect(x0 + inset, y0 + inset, cell - inset * 2, cell - inset * 2);
      }
    }
  },
};
