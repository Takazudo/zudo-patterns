import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
    advanced: true,
  },
];

/**
 * Isometric cube grid — three families of 30°/150°/vertical rules forming an
 * isometric lattice of cubes. All three line families drawn unconditionally.
 */
// scheme-mode: semantic
export const isometricCubeGrid: PatternGenerator = {
  name: 'isometric-cube-grid',
  displayName: 'Isometric Cube Grid',
  description: 'Three rule families at 30/150/vertical forming an isometric cube lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = Math.max(width, height) / (divisions * granularity);

    // Three unconditional seed picks — one per line family.
    const pickA = Math.floor(rand() * fgColors.length);
    const pickB = Math.floor(rand() * fgColors.length);
    const pickC = Math.floor(rand() * fgColors.length);
    const colorA = fgColors[pickA % fgColors.length];
    const colorB = fgColors[pickB % fgColors.length] ?? colorA;
    const colorC = fgColors[pickC % fgColors.length] ?? colorA;

    ctx.setLineDash([]);
    ctx.lineWidth = lineWidth;

    const diag = width + height;
    const slope = Math.tan((30 * Math.PI) / 180); // isometric 30° rise
    // Horizontal spacing between parallel diagonals projected onto x-axis.
    const stepX = cell;
    const steps = Math.ceil(diag / stepX) + 6;

    // Family A: +30° lines (y = slope*x + k).
    ctx.strokeStyle = colorA;
    for (let i = -3; i < steps; i++) {
      const k = i * cell - height;
      ctx.beginPath();
      ctx.moveTo(0, slope * 0 + k);
      ctx.lineTo(width, slope * width + k);
      ctx.stroke();
    }

    // Family B: -30° lines (y = -slope*x + k).
    ctx.strokeStyle = colorB;
    for (let i = -3; i < steps; i++) {
      const k = i * cell;
      ctx.beginPath();
      ctx.moveTo(0, -slope * 0 + k);
      ctx.lineTo(width, -slope * width + k);
      ctx.stroke();
    }

    // Family C: vertical rules.
    ctx.strokeStyle = colorC;
    const cols = Math.ceil(width / cell) + 4;
    for (let c = -2; c < cols; c++) {
      const x = c * cell;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  },
};
