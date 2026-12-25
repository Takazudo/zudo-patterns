import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'hexSize',
    label: 'Hex Size',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
];

/**
 * Hex mosaic with grout — pointy-top hexagonal mosaic tiles packed in offset
 * rows, each tile inset by the grout width so the background colour shows as
 * the joint. Per-tile tint reads as a hand-laid ceramic hex floor.
 */
// scheme-mode: semantic — bg = grout, fgColors = tile tints
export const hexMosaicGrout: PatternGenerator = {
  name: 'hex-mosaic-grout',
  displayName: 'Hex Mosaic Grout',
  description: 'Offset hexagonal mosaic tiles with grout joints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const r = Math.max(6, getParam(options, paramDefs, 'hexSize') / granularity);

    // Pointy-top hex metrics.
    const hexW = Math.sqrt(3) * r;
    const hexH = 2 * r;
    const rowStep = (3 / 4) * hexH;

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / rowStep) + 4;
    const inset = Math.max(0, r - groutWidth);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + r;
      const rowOffset = row % 2 === 0 ? 0 : hexW / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + rowOffset + hexW / 2;
        const tint = rand();
        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        ctx.fillStyle = darken(base, 0.82 + tint * 0.28);
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI / 180) * (60 * i - 90);
          const px = cx + inset * Math.cos(ang);
          const py = cy + inset * Math.sin(ang);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
