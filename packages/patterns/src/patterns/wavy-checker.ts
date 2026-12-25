import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Wave amplitude as a fraction of a cell.
  { type: 'slider', key: 'amplitude', label: 'Wave Amplitude', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  // Number of full wave cycles across the canvas.
  { type: 'slider', key: 'waves', label: 'Wave Count', min: 0.5, max: 6, step: 0.25, defaultValue: 2 },
];

/**
 * Wavy checker — a checkerboard whose row and column grid lines follow sine
 * waves, so the squares undulate. Each cell is drawn as a quad whose corners
 * are offset by row/column sine displacements.
 */
// scheme-mode: minimal-2
export const wavyChecker: PatternGenerator = {
  name: 'wavy-checker',
  displayName: 'Wavy Checker',
  description: 'Checkerboard whose rows and columns follow sine waves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const waves = getParam(options, paramDefs, 'waves');

    const cell = (Math.max(width, height) / 14) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor the undistorted grid about the canvas center so granularity scales
    // symmetrically. The sine distortion field is unchanged.
    const { ox: gridOx, oy: gridOy } = centeredGridOrigin(width, height, cell);

    const fgIdx = Math.floor(rand() * fgColors.length);
    const fg = fgColors[fgIdx];

    const amp = amplitude * cell;
    const kx = (waves * Math.PI * 2) / width;
    const ky = (waves * Math.PI * 2) / height;
    const phase = rand() * Math.PI * 2;

    // Column lines wave vertically (offset y by x), row lines wave horizontally.
    const pt = (gx: number, gy: number): [number, number] => {
      const wox = Math.sin(gy * ky + phase) * amp;
      const woy = Math.sin(gx * kx + phase) * amp;
      return [gx + wox, gy + woy];
    };

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 !== 0) continue;
        const x0 = col * cell + gridOx;
        const y0 = row * cell + gridOy;
        if (x0 < -cell * 2 || x0 > width + cell || y0 < -cell * 2 || y0 > height + cell) continue;
        const [ax, ay] = pt(x0, y0);
        const [bx, by] = pt(x0 + cell, y0);
        const [cx, cy] = pt(x0 + cell, y0 + cell);
        const [dx, dy] = pt(x0, y0 + cell);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.lineTo(cx, cy);
        ctx.lineTo(dx, dy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
