import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'pixelSize',
    label: 'Pixel Size (Granularity)',
    type: 'slider',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    // Seed-picks which fg palette slot offset starts the color set (rng-choice).
    // The shuffled fgColors are sliced from [colorOffset..colorOffset+colorCount-1].
    key: 'colorOffset',
    label: 'Color Offset',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Pixel check — small mosaic-square checker with a pixelated look.
 * Tiny squares on a regular grid alternate between a small set of palette colors,
 * producing a dense mosaic / pixel-art background texture.
 */
// scheme-mode: semantic
export const pixelCheck: PatternGenerator = {
  name: 'pixel-check',
  displayName: 'Pixel Check',
  description: 'Small mosaic squares in alternating colors — pixel-art checker texture',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const pixelSize = Math.max(width, height) / getParam(options, paramDefs, 'pixelSize');
    const colorCount = Math.round(getParam(options, paramDefs, 'colorCount'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, pixelSize);

    // Pick colors: bg + up to colorCount fgColors starting from colorOffset slot
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];
    const colors: string[] = [bg, ...rotatedFg.slice(0, colorCount - 1)];

    const cols = Math.ceil(width / pixelSize) + 3;
    const rows = Math.ceil(height / pixelSize) + 3;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const colorIdx = (row + col) % colors.length;
        const safeIdx = wrapIndex(colorIdx, colors.length);
        ctx.fillStyle = colors[safeIdx];
        ctx.fillRect(col * pixelSize + ox, row * pixelSize + oy, pixelSize, pixelSize);
      }
    }
  },
};
