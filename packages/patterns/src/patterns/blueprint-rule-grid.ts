import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'minorDivisions',
    label: 'Minor Divisions',
    min: 10,
    max: 44,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'majorEvery',
    label: 'Major Every N',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'tickSize',
    label: 'Major Tick Size',
    min: 0,
    max: 8,
    step: 0.5,
    defaultValue: 3,
    advanced: true,
  },
];

/**
 * Blueprint rule grid — a technical-drawing grid: faint minor lines, bolder major
 * lines every N cells, plus crosshair tick marks at major intersections.
 * All line families drawn unconditionally.
 */
// scheme-mode: semantic
export const blueprintRuleGrid: PatternGenerator = {
  name: 'blueprint-rule-grid',
  displayName: 'Blueprint Rule Grid',
  description: 'Technical blueprint grid: minor + major rules with crosshair tick marks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const minorDivisions = Math.round(getParam(options, paramDefs, 'minorDivisions'));
    const majorEvery = Math.round(getParam(options, paramDefs, 'majorEvery'));
    const tickSize = getParam(options, paramDefs, 'tickSize');

    const cell = Math.max(width, height) / (minorDivisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for the major/tick accent color.
    const pick = Math.floor(rand() * fgColors.length);
    const minorColor = withAlpha(fgColors[0], 0.4);
    const majorColor = fgColors[pick % fgColors.length] ?? fgColors[0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);

    // Minor lines.
    ctx.strokeStyle = minorColor;
    ctx.lineWidth = 0.5;
    for (let c = -2; c < cols; c++) {
      if (c % majorEvery === 0) continue;
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      if (r % majorEvery === 0) continue;
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Major lines.
    ctx.strokeStyle = majorColor;
    ctx.lineWidth = 1.5;
    for (let c = -2; c < cols; c++) {
      if (c % majorEvery !== 0) continue;
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      if (r % majorEvery !== 0) continue;
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Crosshair ticks at major intersections.
    if (tickSize > 0) {
      ctx.lineWidth = 1.5;
      for (let r = -2; r < rows; r++) {
        if (r % majorEvery !== 0) continue;
        for (let c = -2; c < cols; c++) {
          if (c % majorEvery !== 0) continue;
          const x = c * cell + ox;
          const y = r * cell + oy;
          if (x < -tickSize || x > width + tickSize || y < -tickSize || y > height + tickSize) continue;
          ctx.beginPath();
          ctx.moveTo(x - tickSize, y);
          ctx.lineTo(x + tickSize, y);
          ctx.moveTo(x, y - tickSize);
          ctx.lineTo(x, y + tickSize);
          ctx.stroke();
        }
      }
    }
  },
};
