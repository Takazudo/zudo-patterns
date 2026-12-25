import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of stripe bands in one irregular madras repeat.
  { type: 'slider', key: 'repeatBands', label: 'Repeat Bands', min: 4, max: 10, step: 1, defaultValue: 6 },
  // Opacity of the crossing bands forming the woven madras blend.
  { type: 'slider', key: 'weaveBlend', label: 'Weave Blend', min: 0.35, max: 0.75, step: 0.05, defaultValue: 0.5 },
  // Granularity scales the base band size (tiling).
  granularityParam({ label: 'Plaid Size' }),
];

/**
 * Madras Plaid Blocks — the irregular multi-color madras plaid: uneven-width
 * color bands (sizes seeded per band) crossed horizontally and vertically with
 * translucent weave so the field reads as bright woven cotton blocks.
 */
// scheme-mode: semantic — many fg band colors woven in two directions
export const madrasPlaidBlocks: PatternGenerator = {
  name: 'madras-plaid-blocks',
  displayName: 'Madras Plaid Blocks',
  description: 'Irregular multi-color madras plaid of uneven woven color bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const repeatBands = Math.round(getParam(options, paramDefs, 'repeatBands'));
    const weaveBlend = getParam(options, paramDefs, 'weaveBlend');
    const granularity = getParam(options, paramDefs, 'granularity');

    const base = (Math.max(width, height) / 16) * granularity;

    // Build one irregular repeat of band widths + colors (seeded, unconditional).
    const widths: number[] = [];
    const colors: string[] = [];
    let repeatLen = 0;
    for (let i = 0; i < repeatBands; i++) {
      const w = base * (0.6 + rand() * 0.9);
      const c = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      widths.push(w);
      colors.push(c);
      repeatLen += w;
    }

    // Center the repeat about the canvas middle via the grid-origin helper.
    const { ox, oy } = centeredGridOrigin(width, height, repeatLen);

    // Horizontal opaque bands.
    let y = oy - repeatLen;
    let bi = 0;
    while (y < height + repeatLen) {
      const bw = widths[bi % repeatBands];
      if (y + bw > 0 && y < height) {
        ctx.fillStyle = colors[bi % repeatBands];
        ctx.fillRect(0, y, width, bw);
      }
      y += bw;
      bi++;
    }

    // Vertical translucent bands for the woven crossings.
    let x = ox - repeatLen;
    let ci = 0;
    while (x < width + repeatLen) {
      const bw = widths[ci % repeatBands];
      if (x + bw > 0 && x < width) {
        ctx.fillStyle = withAlpha(colors[(ci + 1) % repeatBands], weaveBlend);
        ctx.fillRect(x, 0, bw, height);
      }
      x += bw;
      ci++;
    }
  },
};
