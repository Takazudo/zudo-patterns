import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'armThickness', label: 'Arm Thickness', min: 0.2, max: 0.6, step: 0.05, defaultValue: 0.38 },
  { type: 'slider', key: 'extrudeDepth', label: 'Extrude Depth', min: 0.1, max: 0.5, step: 0.05, defaultValue: 0.28 },
  { type: 'slider', key: 'sideDarkness', label: 'Side Face Darkness', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.5 },
  granularityParam(),
];

/**
 * Extruded Cross Lattice — a connected grid of plus/cross shapes raised off the
 * surface toward the lower-right, their darkened side walls joining into one
 * continuous faux-3D tube wall. Each cross is drawn back-to-front: the extruded
 * depth quads first, then the bright top cap, so the lattice reads as a solid
 * embossed grille standing above the background.
 */
// scheme-mode: semantic — bg + cross top cap + darkened extrusion walls from fg pool
export const extrudedCrossLattice: PatternGenerator = {
  name: 'extruded-cross-lattice',
  displayName: 'Extruded Cross Lattice',
  description: 'A connected plus-shaped grille extruded toward the lower-right, with darkened side walls forming a continuous raised faux-3D lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const extrudeDepth = getParam(options, paramDefs, 'extrudeDepth');
    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const arm = cell * armThickness; // half-width of each cross arm
    const dx = cell * extrudeDepth;
    const dy = cell * extrudeDepth;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Cross-arm rectangles (relative to cell center): horizontal + vertical bars.
    // Their union is a plus; overlapping fills are harmless on the solid cap.
    const halfH = cell * 0.5;

    // Draw back-to-front (top rows first) so nearer crosses overlap farther walls.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // unconditional draw to keep PRNG stable across param changes
        const pick = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const cap = fgColors[pick % fgColors.length];
        const side = darken(cap, sideDarkness);

        const hRect = { x: cx - halfH, y: cy - arm, w: cell, h: arm * 2 };
        const vRect = { x: cx - arm, y: cy - halfH, w: arm * 2, h: cell };

        // Side walls of the extrusion (drawn first / behind the cap).
        ctx.fillStyle = side;
        for (const r of [hRect, vRect]) {
          // bottom wall
          ctx.beginPath();
          ctx.moveTo(r.x, r.y + r.h);
          ctx.lineTo(r.x + r.w, r.y + r.h);
          ctx.lineTo(r.x + r.w + dx, r.y + r.h + dy);
          ctx.lineTo(r.x + dx, r.y + r.h + dy);
          ctx.closePath();
          ctx.fill();
          // right wall
          ctx.beginPath();
          ctx.moveTo(r.x + r.w, r.y);
          ctx.lineTo(r.x + r.w + dx, r.y + dy);
          ctx.lineTo(r.x + r.w + dx, r.y + r.h + dy);
          ctx.lineTo(r.x + r.w, r.y + r.h);
          ctx.closePath();
          ctx.fill();
        }

        // Top cap (plus shape) drawn on top of the walls.
        ctx.fillStyle = cap;
        ctx.fillRect(hRect.x, hRect.y, hRect.w, hRect.h);
        ctx.fillRect(vRect.x, vRect.y, vRect.w, vRect.h);
      }
    }
  },
};
