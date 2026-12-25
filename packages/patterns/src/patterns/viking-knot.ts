import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Ring Size (Granularity)' }),
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.06,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.12,
  },
];

/**
 * Viking Knot — Norse interlaced ring-chain knotwork bands.
 * Horizontal bands of overlapping rings woven over-under like a chain,
 * each band offset to give the classic Norse chain-mail braid look.
 */
// scheme-mode: semantic — bg + ring chain strands from fg pool
export const vikingKnot: PatternGenerator = {
  name: 'viking-knot',
  displayName: 'Viking Knot',
  description: 'Norse interlaced ring-chain knotwork bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount')));
    const strandFactor = getParam(options, paramDefs, 'strandWidth');

    const bandHeight = height / bandCount;
    const ringSpacing = (bandHeight * 0.9) / granularity;
    const ringRadius = ringSpacing * 0.6;
    const strandWidth = Math.max(1, ringRadius * strandFactor * 3);

    ctx.lineCap = 'round';

    const cols = Math.ceil(width / ringSpacing) + 4;
    const { ox } = centeredGridOrigin(width, height, ringSpacing);

    for (let band = -1; band <= bandCount; band++) {
      const cy = band * bandHeight + bandHeight / 2;
      const bandColorBase = Math.floor(rand() * fgColors.length);
      if (cy < -bandHeight || cy > height + bandHeight) continue;

      const color = fgColors[wrapIndex(bandColorBase, fgColors.length)];

      // Two interleaved rows of rings (offset) form the chain
      for (let pass = 0; pass < 2; pass++) {
        for (let i = -2; i < cols; i++) {
          const offset = pass === 0 ? 0 : ringSpacing / 2;
          const cx = i * ringSpacing + offset + ox;
          if (cx < -ringSpacing || cx > width + ringSpacing) continue;
          // bg halo first for woven gap, then strand
          ctx.beginPath();
          ctx.arc(cx, cy + (pass === 0 ? -ringRadius * 0.3 : ringRadius * 0.3), ringRadius, 0, Math.PI * 2);
          ctx.strokeStyle = bg;
          ctx.lineWidth = strandWidth + Math.max(2, strandWidth * 0.5);
          ctx.stroke();
          ctx.strokeStyle = pass === 0 ? color : darken(color, 0.3);
          ctx.lineWidth = strandWidth;
          ctx.stroke();
        }
      }
    }
  },
};
