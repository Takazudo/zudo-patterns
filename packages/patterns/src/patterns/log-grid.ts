import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'decades',
    label: 'Decades',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    // hardcoded-const: minor (mantissa 2–9) line width (was literal 0.5)
    type: 'slider',
    key: 'minorLineWidth',
    label: 'Minor Line Width',
    min: 0.25,
    max: 2,
    step: 0.25,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    // hardcoded-const: decade (mantissa 1) line width (was literal 1.5)
    type: 'slider',
    key: 'decadeLineWidth',
    label: 'Decade Line Width',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
    advanced: true,
  },
];

/**
 * Logarithmic grid — semilog graph paper where vertical lines crowd together within
 * each decade following a log10 mantissa spacing (1,2,3…9) and the decade boundaries
 * carry bolder lines; horizontal lines stay evenly spaced. Granularity scales rows.
 */
// scheme-mode: semantic
export const logGrid: PatternGenerator = {
  name: 'log-grid',
  displayName: 'Log Grid',
  description: 'Semilog graph paper with log-spaced vertical lines crowding inside each decade',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const decades = Math.max(1, Math.round(getParam(options, paramDefs, 'decades')));
    const minorLineWidth = getParam(options, paramDefs, 'minorLineWidth');
    const decadeLineWidth = getParam(options, paramDefs, 'decadeLineWidth');

    const minorColor = fgColors[0];
    const decadeColor = fgColors[1] ?? fgColors[0];

    // Width per decade — granularity stretches each decade so higher = fewer, wider decades.
    const decadeWidth = (width / decades) * granularity;

    // Evenly spaced horizontal lines; granularity scales the row count (denser at higher g).
    const baseRows = 12;
    const rows = Math.max(2, Math.round(baseRows * granularity));
    // Guard min row spacing so small canvases keep distinct horizontal lines.
    const rowStep = Math.max(2, height / rows);

    ctx.setLineDash([]);

    // Vertical log-spaced lines, drawn minor-first then decade boundaries on top.
    // Extend the decade range ±1 beyond the canvas so edges never show a gap.
    const startDecade = -1;
    const endDecade = Math.ceil(width / decadeWidth) + 1;

    ctx.strokeStyle = minorColor;
    ctx.lineWidth = minorLineWidth;
    for (let d = startDecade; d < endDecade; d++) {
      const base = d * decadeWidth;
      // mantissa 2..9 → log10(m) fraction across the decade
      for (let m = 2; m <= 9; m++) {
        const x = base + Math.log10(m) * decadeWidth;
        if (x < -1 || x > width + 1) continue;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }

    ctx.strokeStyle = decadeColor;
    ctx.lineWidth = decadeLineWidth;
    for (let d = startDecade; d <= endDecade; d++) {
      // mantissa 1 → decade boundary (log10(1) === 0)
      const x = d * decadeWidth;
      if (x < -1 || x > width + 1) continue;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Horizontal reference lines, evenly spaced; extend +4 beyond canvas bottom.
    ctx.strokeStyle = decadeColor;
    ctx.lineWidth = minorLineWidth;
    const hLines = Math.ceil(height / rowStep) + 4;
    for (let r = -2; r < hLines; r++) {
      const y = r * rowStep;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
