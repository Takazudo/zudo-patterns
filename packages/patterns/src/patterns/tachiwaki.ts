import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'columnWidth',
    label: 'Column Width (Granularity)',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    // Bulge amplitude of the rising-steam columns as a fraction of width. was 0.35.
    key: 'bulge',
    label: 'Bulge',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.35,
  },
  {
    // Vertical wavelength of the swelling, in column-widths. was 2.2.
    key: 'wavelength',
    label: 'Wavelength',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.1,
    defaultValue: 2.2,
  },
  colorOffsetParam(),
];

/**
 * Tachiwaki — the rising-steam motif: paired vertical lines that swell apart and
 * pinch together in a slow sine, like columns of steam climbing the field. Each
 * column's phase is offset so the rising vapour staggers across the width.
 */
// scheme-mode: semantic — bg fill + rising-steam column strokes cycled from fg pool
export const tachiwaki: PatternGenerator = {
  name: 'tachiwaki',
  displayName: 'Tachiwaki',
  description: 'The rising-steam motif — paired vertical lines that swell and pinch in a slow sine, like staggered columns of vapour climbing the field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const colW = Math.max(width, height) / getParam(options, paramDefs, 'columnWidth');
    const bulge = getParam(options, paramDefs, 'bulge');
    const wavelength = getParam(options, paramDefs, 'wavelength') * colW;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox } = centeredGridOrigin(width, height, colW);
    const cols = Math.ceil(width / colW) + 4;
    const lw = Math.max(0.75, colW * 0.05);
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    const steps = Math.max(12, Math.ceil(height / 3));

    let idx = 0;
    for (let col = -2; col < cols; col++) {
      const baseX = col * colW + colW / 2 + ox;
      // Per-column phase offset (rand consumed unconditionally).
      const phase = rand() * Math.PI * 2;
      if (baseX < -colW || baseX > width + colW) {
        idx++;
        continue;
      }
      ctx.strokeStyle = pick(idx);
      // Left and right swelling edges of the steam column.
      for (const side of [-1, 1]) {
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const y = (s / steps) * (height + colW) - colW / 2;
          const swell = Math.sin((y / wavelength) * Math.PI * 2 + phase);
          const x = baseX + side * colW * (0.12 + bulge * (0.5 + 0.5 * swell));
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      idx++;
    }
  },
};
