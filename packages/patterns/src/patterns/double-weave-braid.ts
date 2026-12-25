import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 22,
    max: 120,
    step: 2,
    defaultValue: 54,
  },
  {
    type: 'slider',
    key: 'strandCount',
    label: 'Strands',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Double-weave braid — horizontal braids where many strands cross in a
 * tight double-weave (each strand passes over two, under two). All strands
 * are drawn as overlapping sine waves, then the crossing segments are
 * redrawn on top following the over-two/under-two rule to fake the weave.
 */
// scheme-mode: semantic — bg + strand colors from fg pool
export const doubleWeaveBraid: PatternGenerator = {
  name: 'double-weave-braid',
  displayName: 'Double-Weave Braid',
  description: 'Tight double-weave braids of many over-two/under-two strands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const strandCount = Math.round(getParam(options, paramDefs, 'strandCount'));
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cellW = bandHeight * 0.7;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / bandHeight) + 4;
    const amp = bandHeight * 0.3;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    const strandY = (cy: number, col: number, s: number) =>
      cy + Math.sin(col * Math.PI + (s * 2 * Math.PI) / strandCount) * amp;

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      if (cy < -bandHeight || cy > height + bandHeight) continue;

      // Draw all strands as overlapping waves.
      for (let s = 0; s < strandCount; s++) {
        ctx.strokeStyle = fgColors[(colorBase + s) % fgColors.length];
        ctx.beginPath();
        for (let col = -2; col <= cols; col++) {
          const x = col * cellW;
          const y = strandY(cy, col, s);
          if (col === -2) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Redraw the over strand's crossing segment per column. The over strand
      // advances by 2 each column (over-two/under-two double weave).
      for (let col = -2; col <= cols; col++) {
        const overS = ((((col * 2) % strandCount) + strandCount) % strandCount);
        ctx.strokeStyle = fgColors[(colorBase + overS) % fgColors.length];
        const x0 = (col - 0.5) * cellW;
        const x1 = (col + 0.5) * cellW;
        ctx.beginPath();
        ctx.moveTo(x0, strandY(cy, col - 0.5, overS));
        ctx.lineTo(x1, strandY(cy, col + 0.5, overS));
        ctx.stroke();
      }
    }
  },
};
