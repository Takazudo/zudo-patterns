import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of shell cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Number of nested arc ribs drawn inside each shell.
  { type: 'slider', key: 'ribCount', label: 'Rib Count', min: 2, max: 7, step: 1, defaultValue: 4 },
  // Stroke width of the arc ribs in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the shell size (tiling).
  granularityParam({ label: 'Shell Size' }),
];

/**
 * Scallop Shell Arc Grid — a grid of scallop shells, each rendered as a fan of
 * concentric arc ribs radiating from the hinge point.
 */
// scheme-mode: semantic — bg + per-shell fg arc colors
export const scallopShellArcGrid: PatternGenerator = {
  name: 'scallop-shell-arc-grid',
  displayName: 'Scallop Shell Arc Grid',
  description: 'A grid of scallop shells drawn as fans of concentric arc ribs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const ribCount = Math.round(getParam(options, paramDefs, 'ribCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    ctx.lineWidth = lineWidth;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const hingeX = col * cell + ox + cell * 0.5;
        const hingeY = row * cell + oy + cell;
        if (hingeX < -cell || hingeX > width + cell || hingeY < -cell || hingeY > height + cell) continue;
        const ci = (row + col + pick) % fgColors.length;
        ctx.strokeStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
        for (let r = 1; r <= ribCount; r++) {
          const radius = (cell * r) / ribCount;
          ctx.beginPath();
          ctx.arc(hingeX, hingeY, radius, Math.PI, 2 * Math.PI);
          ctx.stroke();
        }
      }
    }
  },
};
