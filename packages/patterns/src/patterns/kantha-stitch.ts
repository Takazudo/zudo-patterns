import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rowGap',
    label: 'Row Spacing (Granularity)',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'dashLen',
    label: 'Stitch Length',
    type: 'slider',
    min: 3,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  {
    key: 'waviness',
    label: 'Row Waviness',
    type: 'slider',
    min: 0,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Kantha — the running-stitch quilting of Bengal: rows of short dashed stitches
 * marching across the cloth, the rows gently undulating and offset so the hand-
 * sewn texture ripples. Each row takes a palette colour from the fg pool.
 */
// scheme-mode: semantic — bg fill + dashed running-stitch rows cycled from fg pool
export const kanthaStitch: PatternGenerator = {
  name: 'kantha-stitch',
  displayName: 'Kantha Stitch',
  description: 'Bengali kantha running-stitch quilting — rows of short dashed hand-stitches that march across the cloth and gently undulate, each row a palette colour.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const rowGap = getParam(options, paramDefs, 'rowGap');
    // Clamp AFTER the getParam draw so PRNG draw count is unchanged. Floor
    // matches the paramDef `dashLen` min (pgen#3357): below ~3px the running stitches
    // shrink to specks and the rows nearly vanish at full size.
    const dashLen = Math.max(3, getParam(options, paramDefs, 'dashLen'));
    const waviness = getParam(options, paramDefs, 'waviness');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    // Floor the stroke at 1px: rowGap <= 6 drives rowGap*0.16 sub-pixel, which
    // renders as a barely-visible thread on a full-size canvas (pgen#3357).
    ctx.lineWidth = Math.max(1, rowGap * 0.16);
    ctx.lineCap = 'butt';

    const gap = dashLen * 0.9; // gap between stitches
    const stride = dashLen + gap;
    const rows = Math.ceil(height / rowGap) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      const yBase = row * rowGap;
      const phase = row * 0.7; // stagger the dash offset per row
      const wave = (row % 2 === 0 ? 1 : -1) * waviness;
      ctx.strokeStyle = pick(idx);

      const start = (((phase * stride) % stride) + stride) % stride;
      for (let x = -stride + start; x < width + stride; x += stride) {
        const y0 = yBase + Math.sin((x / 28) + phase) * wave;
        const y1 = yBase + Math.sin(((x + dashLen) / 28) + phase) * wave;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x + dashLen, y1);
        ctx.stroke();
      }
      idx++;
    }
  },
};
