import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of ring cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 4, max: 16, step: 1, defaultValue: 9 },
  // Radius of each ring relative to the cell size.
  { type: 'slider', key: 'ringRatio', label: 'Ring Size', min: 0.2, max: 0.48, step: 0.01, defaultValue: 0.36 },
  // Stroke width of each ring in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  // Granularity scales the lattice spacing (tiling).
  granularityParam({ label: 'Ring Spacing' }),
];

/**
 * Polka Ring Lattice — a polka-dot layout where each dot is an open ring,
 * laid out on a quincunx lattice with offset alternate rows.
 */
// scheme-mode: semantic — bg + fgColors cycle across the lattice
export const polkaRingLattice: PatternGenerator = {
  name: 'polka-ring-lattice',
  displayName: 'Polka Ring Lattice',
  description: 'A quincunx lattice of open polka rings with offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const ringRatio = getParam(options, paramDefs, 'ringRatio');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.lineWidth = lineWidth;

    const radius = cell * ringRatio;
    for (let row = -2; row < rows; row++) {
      const shift = (((row % 2) + 2) % 2) * 0.5;
      for (let col = -2; col < cols; col++) {
        const cx = (col + shift) * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.strokeStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
