import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'panes',
    label: 'Panes Across',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Mullion Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'inset',
    label: 'Pane Inset',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.08,
    advanced: true,
  },
];

/**
 * Windowpane frame grid — wide mullion bars dividing the canvas into framed panes,
 * each pane outlined as an inset rectangle so the grid reads as window glazing bars.
 */
// scheme-mode: semantic
export const windowpaneFrameGrid: PatternGenerator = {
  name: 'windowpane-frame-grid',
  displayName: 'Windowpane Frame Grid',
  description: 'Thick mullion bars dividing the field into framed inset window panes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const panes = Math.round(getParam(options, paramDefs, 'panes'));
    const barWidth = getParam(options, paramDefs, 'barWidth');
    const inset = getParam(options, paramDefs, 'inset');

    const cell = Math.max(width, height) / (panes * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick selects the mullion vs pane-frame color pairing.
    const pick = Math.floor(rand() * fgColors.length);
    const barColor = fgColors[pick % fgColors.length];
    const frameColor = fgColors[(pick + 1) % fgColors.length] ?? barColor;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const pad = inset * cell;

    ctx.setLineDash([]);

    // Mullion bars (thick rules).
    ctx.strokeStyle = barColor;
    ctx.lineWidth = barWidth;
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Inset pane outlines.
    ctx.strokeStyle = frameColor;
    ctx.lineWidth = Math.max(0.75, barWidth * 0.35);
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox + pad;
        const y = r * cell + oy + pad;
        const s = cell - pad * 2;
        if (x > width || y > height || x + s < 0 || y + s < 0) continue;
        ctx.strokeRect(x, y, s, s);
      }
    }
  },
};
