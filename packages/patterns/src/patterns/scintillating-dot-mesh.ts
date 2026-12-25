import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base spacing of the grid lines in px (before granularity fold).
  { type: 'slider', key: 'spacing', label: 'Grid Spacing', min: 16, max: 64, step: 2, defaultValue: 36 },
  // Width of the grey bars between cells.
  { type: 'slider', key: 'barWidth', label: 'Bar Width', min: 2, max: 16, step: 1, defaultValue: 6 },
  // Radius of the disc at each intersection.
  { type: 'slider', key: 'dotRadius', label: 'Dot Radius', min: 2, max: 12, step: 1, defaultValue: 6 },
];

/**
 * Scintillating dot mesh — a Hermann/scintillating grid: bars between cells
 * with bright discs at each intersection. The discs appear to flicker dark as
 * the eye saccades across the mesh.
 */
// scheme-mode: minimal-2
export const scintillatingDotMesh: PatternGenerator = {
  name: 'scintillating-dot-mesh',
  displayName: 'Scintillating Dot Mesh',
  description: 'Bar grid with bright intersection discs that flicker (scintillating grid)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const barWidth = getParam(options, paramDefs, 'barWidth');
    // Clamp the disc radius against the effective spacing so discs stay discrete
    // dots — an unclamped seed-randomized radius (up to 12) can exceed spacing/2
    // (down to 8) and tile the whole canvas in one colour (blank render).
    const dotRadius = Math.min(getParam(options, paramDefs, 'dotRadius'), spacing * 0.35);

    const barIdx = Math.floor(rand() * fgColors.length);
    const dotIdx = (barIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const barCol = fgColors[barIdx];
    const dotCol = fgColors[dotIdx];

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    // Vertical bars.
    ctx.fillStyle = barCol;
    for (let col = -2; col < cols; col++) {
      const x = col * spacing + ox;
      if (x < -spacing || x > width + spacing) continue;
      ctx.fillRect(x - barWidth / 2, 0, barWidth, height);
    }
    // Horizontal bars.
    for (let row = -2; row < rows; row++) {
      const y = row * spacing + oy;
      if (y < -spacing || y > height + spacing) continue;
      ctx.fillRect(0, y - barWidth / 2, width, barWidth);
    }
    // Intersection discs.
    ctx.fillStyle = dotCol;
    for (let row = -2; row < rows; row++) {
      const y = row * spacing + oy;
      if (y < -spacing || y > height + spacing) continue;
      for (let col = -2; col < cols; col++) {
        const x = col * spacing + ox;
        if (x < -spacing || x > width + spacing) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
