import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 3, max: 14, step: 1, defaultValue: 7 },
  // Concentric rings drawn inside each cell.
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 2, max: 6, step: 1, defaultValue: 3 },
  // Stroke width of each ring in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the cell size (tiling).
  granularityParam({ label: 'Cell Size' }),
];

/**
 * Concentric Ring Grid — a regular grid where every cell holds a nested set of
 * concentric rings, like a sheet of stamped target motifs.
 */
// scheme-mode: semantic — bg + fgColors cycle per ring radius
export const concentricRingGrid: PatternGenerator = {
  name: 'concentric-ring-grid',
  displayName: 'Concentric Ring Grid',
  description: 'A grid of cells each filled with nested concentric rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.lineWidth = lineWidth;

    const maxR = cell * 0.46;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        for (let r = ringCount; r >= 1; r--) {
          const radius = (maxR * r) / ringCount;
          ctx.strokeStyle = fgColors[(offset + r) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
