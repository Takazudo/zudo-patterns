import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Stitch Size (Granularity)' }),
  {
    key: 'bandVariety',
    label: 'Band Variety',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'colorShift',
    label: 'Color Shift',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
    ],
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Fair-Isle Bands — Fair-Isle knitting horizontal motif bands. Stacked rows of
 * classic colorwork motifs (X's, diamonds, dots) rendered as a grid of square
 * stitches, each band drawn in a different palette color over the ground.
 */
// scheme-mode: semantic — bg ground + per-band motif stitches from fg pool
export const fairIsleBands: PatternGenerator = {
  name: 'fair-isle-bands',
  displayName: 'Fair-Isle Bands',
  description: 'Fair-Isle knitting horizontal motif bands (Xs, diamonds, dots)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandVariety = Math.max(2, Math.round(getParam(options, paramDefs, 'bandVariety')));
    const colorShift = Math.round(getParam(options, paramDefs, 'colorShift'));

    const stitch = Math.max(2, (Math.max(width, height) / 48) / granularity);
    const bandStitches = 8; // motif band is 8 stitches tall
    const bandH = bandStitches * stitch;

    const cols = Math.ceil(width / stitch) + 4;
    const rows = Math.ceil(height / bandH) + 4;

    // Anchor both axes about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, stitch);
    const { oy } = centeredGridOrigin(width, height, bandH);

    // Motif generators: each returns whether stitch (sx, sy) within an 8-wide
    // repeat is "on" (motif color). sy is 0..7 within the band.
    const motif = (kind: number, sx: number, sy: number): boolean => {
      const mx = ((sx % 8) + 8) % 8;
      switch (((kind % bandVariety) + bandVariety) % bandVariety) {
        case 0: // X / cross-stitch
          return mx === sy || mx === 7 - sy;
        case 1: // diamond
          return Math.abs(mx - 3.5) + Math.abs(sy - 3.5) < 3.2;
        case 2: // dots
          return mx % 4 === 1 && sy % 4 === 1;
        case 3: // horizontal stripe pair
          return sy === 1 || sy === 6;
        case 4: // zigzag
          return sy === (mx < 4 ? mx : 7 - mx);
        default: // open diamond outline
          return Math.abs(Math.abs(mx - 3.5) + Math.abs(sy - 3.5) - 2.5) < 0.9;
      }
    };

    for (let row = -2; row < rows; row++) {
      const by = row * bandH + oy;
      const kind = Math.floor(rand() * 1000); // unconditional draw, stable per band
      const colorIdx = Math.floor(rand() * fgColors.length);
      if (by < -bandH || by > height + bandH) continue;

      ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorShift, fgColors.length)];
      for (let sy = 0; sy < bandStitches; sy++) {
        const py = by + sy * stitch;
        for (let col = -2; col < cols; col++) {
          const px = col * stitch + ox;
          if (px < -stitch || px > width + stitch) continue;
          if (motif(kind, col, sy)) {
            ctx.fillRect(px, py, stitch + 0.5, stitch + 0.5);
          }
        }
      }
    }
  },
};
