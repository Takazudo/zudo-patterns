import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Ring Scale (Granularity)' }),
  {
    key: 'strandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.06,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    key: 'overlap',
    label: 'Link Overlap',
    type: 'slider',
    min: 0.2,
    max: 0.55,
    step: 0.02,
    defaultValue: 0.38,
  },
  {
    key: 'rowGap',
    label: 'Row Gap',
    type: 'slider',
    min: 1.0,
    max: 1.9,
    step: 0.05,
    defaultValue: 1.35,
  },
];

/**
 * Viking Ring-Chain — rows of horizontally interlocked rings forming continuous
 * Borre-style ring chains. Adjacent links overlap and weave strictly over/under
 * along each chain (a hallmark of Norse ring-chain jewellery and metalwork),
 * with a background halo punched out where a link passes under its neighbour and
 * a darkened-fg inner edge giving each band a beaded, riveted relief.
 */
// scheme-mode: semantic — bg + ring-chain bands from fg pool
export const vikingRingChain: PatternGenerator = {
  name: 'viking-ring-chain',
  displayName: 'Viking Ring-Chain',
  description: 'Rows of interlocked rings woven strictly over and under into continuous Borre-style Norse ring-chains, each link beaded with a riveted metal relief',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');
    const overlap = getParam(options, paramDefs, 'overlap');
    const rowGap = getParam(options, paramDefs, 'rowGap');

    // Ring diameter drives tile scale; granularity grows rings about the field.
    const diameter = Math.max(10, (Math.max(width, height) / 6) / granularity);
    const radius = diameter / 2;
    const stepX = diameter * (1 - overlap); // horizontal advance per link
    const stepY = diameter * rowGap; // vertical advance per chain row
    const strandWidth = Math.max(1.5, diameter * strandFactor);
    const haloWidth = strandWidth + Math.max(2, strandWidth * 0.85);

    const cols = Math.ceil(width / Math.max(1, stepX)) + 4;
    const rows = Math.ceil(height / Math.max(1, stepY)) + 4;

    ctx.lineCap = 'round';

    // Center the chains so granularity scales symmetrically about the canvas center.
    const ox = (width - (cols - 4) * stepX) / 2;
    const oy = (height - (rows - 4) * stepY) / 2;

    // Two passes per row: pass 0 punches the bg halo, pass 1 paints the band.
    // Within each row, even-index links draw first (under), odd-index links draw
    // last (over) so the chain weaves consistently along its length.
    for (let row = -2; row < rows; row++) {
      const cy = row * stepY + oy;
      for (let pass = 0; pass < 2; pass++) {
        for (let parity = 0; parity < 2; parity++) {
          for (let col = -2; col < cols; col++) {
            const cx = col * stepX + ox;
            // Consume one rand draw per link unconditionally for PRNG stability.
            const colorPick = Math.floor(rand() * fgColors.length);
            if ((col & 1) !== parity) continue;
            if (cx < -diameter || cx > width + diameter || cy < -diameter || cy > height + diameter) continue;

            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            if (pass === 0) {
              ctx.strokeStyle = bg;
              ctx.lineWidth = haloWidth;
              ctx.stroke();
            } else {
              const color = fgColors[wrapIndex(colorPick + row, fgColors.length)];
              ctx.strokeStyle = color;
              ctx.lineWidth = strandWidth;
              ctx.stroke();
              // Inner riveted edge — darkened-fg highlight inside the band.
              ctx.beginPath();
              ctx.arc(cx, cy, radius, 0, Math.PI * 2);
              ctx.strokeStyle = darken(color, 0.3);
              ctx.lineWidth = Math.max(0.5, strandWidth * 0.4);
              ctx.stroke();
            }
          }
        }
      }
    }
  },
};
