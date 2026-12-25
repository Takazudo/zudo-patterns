import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of clamshell columns across the canvas at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Vertical compression of each shell (height as a fraction of width).
  { type: 'slider', key: 'flatten', label: 'Flatten', min: 0.4, max: 1, step: 0.02, defaultValue: 0.7 },
  // Stroke width of the shell outline in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the shell size (tiling).
  granularityParam({ label: 'Shell Size' }),
];

/**
 * Clamshell Scallop Stack — rows of filled clamshell half-ovals stacked in
 * offset courses, each shell capped by a thin contrasting outline.
 */
// scheme-mode: semantic — bg + filled shell + outline fg colors
export const clamshellScallopStack: PatternGenerator = {
  name: 'clamshell-scallop-stack',
  displayName: 'Clamshell Scallop Stack',
  description: 'Rows of filled clamshell half-ovals stacked in offset courses',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const flatten = getParam(options, paramDefs, 'flatten');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const cell = (width / cols) * granularity;
    const rx = cell * 0.5;
    const ry = cell * flatten;
    const stepY = ry * 0.85;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    ctx.lineWidth = lineWidth;

    const colCount = Math.ceil(width / cell) + 4;
    const rowCount = Math.ceil(height / stepY) + 4;

    for (let row = -2; row < rowCount; row++) {
      const y = row * stepY + oy;
      const stagger = (row & 1) === 0 ? 0 : rx;
      for (let col = -2; col < colCount; col++) {
        const cx = col * cell + ox + stagger;
        if (cx < -cell || cx > width + cell || y < -cell || y > height + cell) continue;
        const fi = (row + col + pick) % fgColors.length;
        const fill = fgColors[((fi % fgColors.length) + fgColors.length) % fgColors.length];
        const outline = fgColors[(((fi + 3) % fgColors.length) + fgColors.length) % fgColors.length];
        ctx.beginPath();
        ctx.ellipse(cx, y, rx, ry, 0, Math.PI, 2 * Math.PI);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = outline;
        ctx.stroke();
      }
    }
  },
};
