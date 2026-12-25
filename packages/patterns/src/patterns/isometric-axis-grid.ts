import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing between grid lines across the short axis.
  { type: 'slider', key: 'density', label: 'Density', min: 8, max: 28, step: 1, defaultValue: 14 },
  // Whether to draw the optional vertical axis family in addition to the two diagonals.
  {
    type: 'select',
    key: 'verticals',
    label: 'Verticals',
    options: [
      { value: 0, label: 'Off' },
      { value: 1, label: 'On' },
    ],
    defaultValue: 1,
  },
  // Stroke weight of the axis lines.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Grid Scale' }),
];

/**
 * Isometric Axis Grid — an isometric drawing grid: two families of 30°-leaning
 * diagonal lines plus an optional vertical family, forming the triangular axis
 * mesh used for isometric sketching. Cells read as projected cubes.
 */
// scheme-mode: semantic — bg field with two 30° diagonal families + verticals from the fg pool
export const isometricAxisGrid: PatternGenerator = {
  name: 'isometric-axis-grid',
  displayName: 'Isometric Axis Grid',
  description: 'Two 30-degree diagonal line families plus verticals forming an isometric mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const verticals = getParam(options, paramDefs, 'verticals');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const spacing = (Math.min(width, height) / density) / granularity;
    const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const vColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    ctx.lineWidth = weight;
    ctx.strokeStyle = color;

    // Isometric slope: 30 degrees → tan(30) ≈ 0.5774 horizontal per vertical unit.
    const slope = Math.tan(Math.PI / 6);
    const diag = Math.hypot(width, height);
    const count = Math.ceil((width + slope * height * 2 + diag) / spacing) + 8;

    // Down-right diagonal family.
    for (let i = -count; i < count; i++) {
      const x0 = i * spacing;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + slope * height, height);
      ctx.stroke();
    }
    // Up-right diagonal family.
    for (let i = -count; i < count; i++) {
      const x0 = i * spacing;
      ctx.beginPath();
      ctx.moveTo(x0, height);
      ctx.lineTo(x0 + slope * height, 0);
      ctx.stroke();
    }

    // Optional vertical family.
    if (verticals === 1) {
      ctx.strokeStyle = withAlpha(vColor, 0.7);
      const vCols = Math.ceil(width / spacing) + 4;
      for (let i = -2; i < vCols; i++) {
        const x = i * spacing;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }
  },
};
