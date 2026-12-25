import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 20,
    max: 110,
    step: 2,
    defaultValue: 48,
  },
  {
    type: 'slider',
    key: 'strandCount',
    label: 'Strands',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * Plaitwork running band — horizontal decorative plaitwork: several strands
 * weaving in continuous over-under sine waves down the canvas, the medieval
 * manuscript-border plaitwork band. Crossings redrawn on top fake the weave.
 */
// scheme-mode: semantic — bg + strand colors from fg pool
export const plaitworkRunningBand: PatternGenerator = {
  name: 'plaitwork-running-band',
  displayName: 'Plaitwork Band',
  description: 'Running plaitwork bands of woven over-under strands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const strandCount = Math.round(getParam(options, paramDefs, 'strandCount'));
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cellW = bandHeight * 0.9;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / bandHeight) + 4;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      if (cy < -bandHeight || cy > height + bandHeight) continue;
      const amp = bandHeight * 0.32;

      for (let s = 0; s < strandCount; s++) {
        ctx.strokeStyle = fgColors[(colorBase + s) % fgColors.length];
        ctx.beginPath();
        const dir = s % 2 === 0 ? 1 : -1;
        for (let col = -2; col <= cols; col++) {
          const x = col * cellW;
          const y = cy + Math.sin((col / 1) * Math.PI + (s * Math.PI) / strandCount) * amp * dir;
          if (col === -2) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Redraw alternating crossing segments to fake the over-under weave.
      for (let col = -2; col <= cols; col++) {
        const top = ((col % 2) + 2) % 2;
        const s = top === 0 ? 0 : 1;
        ctx.strokeStyle = fgColors[(colorBase + s) % fgColors.length];
        const dir = s % 2 === 0 ? 1 : -1;
        const x0 = (col - 0.5) * cellW;
        const x1 = (col + 0.5) * cellW;
        ctx.beginPath();
        ctx.moveTo(x0, cy + Math.sin((col - 0.5) * Math.PI + (s * Math.PI) / strandCount) * amp * dir);
        ctx.lineTo(x1, cy + Math.sin((col + 0.5) * Math.PI + (s * Math.PI) / strandCount) * amp * dir);
        ctx.stroke();
      }
    }
  },
};
