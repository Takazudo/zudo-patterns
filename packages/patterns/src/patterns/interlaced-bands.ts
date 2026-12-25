import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Band Granularity' }),
  {
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    key: 'colorCount',
    label: 'Band Colors',
    type: 'select',
    options: [
      { value: 2, label: '2 colors' },
      { value: 3, label: '3 colors' },
      { value: 4, label: '4 colors' },
    ],
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Interlaced Bands — over-under interlaced straight band lattice.
 * Horizontal and vertical bands form a plain-weave grid; at each crossing the
 * over/under parity flips like a checkerboard for a continuous basketwork knot.
 */
// scheme-mode: semantic — bg + band colors from fg pool
export const interlacedBands: PatternGenerator = {
  name: 'interlaced-bands',
  displayName: 'Interlaced Bands',
  description: 'Straight horizontal and vertical bands woven over and under each other in a basket-weave grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidthFactor = getParam(options, paramDefs, 'bandWidth');
    const colorCount = Math.round(getParam(options, paramDefs, 'colorCount'));

    const cell = Math.max(width, height) / 9 / granularity;
    const bandW = cell * bandWidthFactor;
    const colors = fgColors.slice(0, Math.max(2, colorCount));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Per-band colors, seeded.
    const hColors: string[] = [];
    const vColors: string[] = [];
    for (let r = -2; r < rows; r++) hColors.push(colors[Math.floor(rand() * colors.length)]);
    for (let c = -2; c < cols; c++) vColors.push(colors[Math.floor(rand() * colors.length)]);

    const gap = 2;

    // Pass 1: draw all horizontal bands.
    for (let r = -2; r < rows; r++) {
      const y = r * cell + cell / 2 + oy;
      if (y < -cell || y > height + cell) continue;
      const color = hColors[r + 2];
      ctx.fillStyle = color;
      ctx.fillRect(0, y - bandW / 2, width, bandW);
      ctx.fillStyle = withAlpha(lighten(color, 0.3), 0.4);
      ctx.fillRect(0, y - bandW / 2, width, bandW * 0.18);
    }

    // Pass 2: vertical bands. At each crossing, where parity says vertical is
    // "under", cut a bg gap so the horizontal band reads as passing over.
    for (let c = -2; c < cols; c++) {
      const x = c * cell + cell / 2 + ox;
      if (x < -cell || x > width + cell) continue;
      const color = vColors[c + 2];

      ctx.fillStyle = color;
      ctx.fillRect(x - bandW / 2, 0, bandW, height);
      ctx.fillStyle = withAlpha(lighten(color, 0.3), 0.4);
      ctx.fillRect(x - bandW / 2, 0, bandW * 0.18, height);

      // Punch under-crossings: where (r + c) is even, horizontal passes over.
      for (let r = -2; r < rows; r++) {
        const y = r * cell + cell / 2 + oy;
        if (y < -cell || y > height + cell) continue;
        if ((r + c) % 2 === 0) {
          const hColor = hColors[r + 2];
          ctx.fillStyle = bg;
          ctx.fillRect(x - bandW / 2 - gap, y - bandW / 2 - gap, bandW + gap * 2, bandW + gap * 2);
          ctx.fillStyle = hColor;
          ctx.fillRect(x - bandW / 2 - gap, y - bandW / 2, bandW + gap * 2, bandW);
          ctx.fillStyle = withAlpha(lighten(hColor, 0.3), 0.4);
          ctx.fillRect(x - bandW / 2 - gap, y - bandW / 2, bandW + gap * 2, bandW * 0.18);
        }
      }
    }
  },
};
