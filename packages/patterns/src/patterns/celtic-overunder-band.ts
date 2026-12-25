import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 26,
    max: 130,
    step: 2,
    defaultValue: 60,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Celtic over-under band — horizontal celtic interlace ribbons: two cords
 * weaving sinusoidally in counter-phase so they cross at regular nodes. Both
 * cords are drawn, then the over cord's crossing segment is redrawn on top,
 * alternating each node to fake the celtic over-under braid.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const celticOverunderBand: PatternGenerator = {
  name: 'celtic-overunder-band',
  displayName: 'Celtic Over-Under Band',
  description: 'Horizontal celtic interlace ribbons crossing over-under',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cellW = bandHeight * 0.6;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / bandHeight) + 4;
    const amp = bandHeight * 0.3;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    const wave = (col: number, phase: number) => Math.sin(col * Math.PI + phase) * amp;

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      if (cy < -bandHeight || cy > height + bandHeight) continue;

      const cordA = fgColors[colorBase % fgColors.length];
      const cordB = fgColors[(colorBase + 1) % fgColors.length];

      // Two counter-phase cords forming the interlace.
      ctx.strokeStyle = cordA;
      ctx.beginPath();
      for (let col = -2; col <= cols; col++) {
        const x = col * cellW;
        const y = cy + wave(col, 0);
        if (col === -2) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.strokeStyle = cordB;
      ctx.beginPath();
      for (let col = -2; col <= cols; col++) {
        const x = col * cellW;
        const y = cy + wave(col, Math.PI);
        if (col === -2) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Redraw the over cord's crossing segment, alternating per node.
      for (let col = -2; col <= cols; col++) {
        const aOver = (((col % 2) + 2) % 2) === 0;
        const phase = aOver ? 0 : Math.PI;
        ctx.strokeStyle = aOver ? cordA : cordB;
        const x0 = (col - 0.5) * cellW;
        const x1 = (col + 0.5) * cellW;
        ctx.beginPath();
        ctx.moveTo(x0, cy + wave(col - 0.5, phase));
        ctx.lineTo(x1, cy + wave(col + 0.5, phase));
        ctx.stroke();
      }
    }
  },
};
