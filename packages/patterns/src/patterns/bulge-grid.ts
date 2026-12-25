import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Strength of the outward bulge distortion at the center.
  { type: 'slider', key: 'bulge', label: 'Bulge Strength', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  // Line thickness of the grid.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 5, step: 0.25, defaultValue: 1.5 },
];

/**
 * Bulge grid — a square grid distorted so it bulges outward at the center,
 * lines bowing toward the edges. Each grid vertex is pushed radially away
 * from the center by a falloff function.
 */
// scheme-mode: minimal-2
export const bulgeGrid: PatternGenerator = {
  name: 'bulge-grid',
  displayName: 'Bulge Grid',
  description: 'Square grid distorted to bulge outward at center — lines bow toward edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bulge = getParam(options, paramDefs, 'bulge');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = (Math.max(width, height) / 16) / granularity;
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    const lineIdx = Math.floor(rand() * fgColors.length);
    ctx.strokeStyle = fgColors[lineIdx];
    ctx.lineWidth = lineWidth;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor the undistorted grid about the canvas center so granularity scales
    // symmetrically. The warp distortion field (cx/cy) is unchanged.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Map a grid point to its bulged screen position.
    const warp = (gx: number, gy: number): [number, number] => {
      const dx = gx - cx;
      const dy = gy - cy;
      const r = Math.hypot(dx, dy);
      if (r < 0.0001) return [gx, gy];
      // Push points outward; effect strongest near center, easing to edges.
      const t = r / maxR;
      const push = 1 + bulge * (1 - t) * (1 - t);
      return [cx + dx * push, cy + dy * push];
    };

    // Vertical lines.
    for (let col = -2; col < cols; col++) {
      ctx.beginPath();
      for (let row = -2; row <= rows; row++) {
        const [px, py] = warp(col * cell + ox, row * cell + oy);
        if (row === -2) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    // Horizontal lines.
    for (let row = -2; row < rows; row++) {
      ctx.beginPath();
      for (let col = -2; col <= cols; col++) {
        const [px, py] = warp(col * cell + ox, row * cell + oy);
        if (col === -2) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  },
};
