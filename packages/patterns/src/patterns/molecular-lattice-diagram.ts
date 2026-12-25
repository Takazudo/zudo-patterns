import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellDivisions', label: 'Cell Divisions', min: 3, max: 14, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'atomRadius', label: 'Atom Radius', min: 0.1, max: 0.4, step: 0.02, defaultValue: 0.22 },
  { type: 'slider', key: 'bondWidth', label: 'Bond Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'diagonalBonds', label: 'Diagonal Bonds', min: 0, max: 1, step: 1, defaultValue: 1 },
  granularityParam(),
];

/**
 * Molecular Lattice Diagram — a crystalline lattice of atoms connected by bonds.
 *
 * Nodes (atoms) sit on a square grid with orthogonal and optional diagonal bonds
 * drawn first (back), then filled atom discs with a ring highlight (front).
 */
// scheme-mode: semantic — bg + bonds/atoms from fg pool
export const molecularLatticeDiagram: PatternGenerator = {
  name: 'molecular-lattice-diagram',
  displayName: 'Molecular Lattice Diagram',
  description: 'Atoms on a square lattice joined by orthogonal and diagonal bonds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const atomRadiusFrac = getParam(options, paramDefs, 'atomRadius');
    const bondWidth = getParam(options, paramDefs, 'bondWidth');
    const diagonalBonds = getParam(options, paramDefs, 'diagonalBonds') >= 0.5;
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellDivisions) / granularity;
    const radius = cell * atomRadiusFrac;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const bondColor = fgColors[0];
    ctx.lineWidth = bondWidth;
    ctx.strokeStyle = withAlpha(bondColor, 0.7);

    // Bonds first (back layer)
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // consume rand unconditionally for stability
        const jitter = rand();
        void jitter;

        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + cell, cy);
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx, cy + cell);
        if (diagonalBonds) {
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + cell, cy + cell);
        }
        ctx.stroke();
      }
    }

    // Atoms (front layer)
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const idx = Math.floor(rand() * fgColors.length);
        const fill = fgColors[(idx + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = Math.max(1, bondWidth * 0.4);
        ctx.strokeStyle = withAlpha(bondColor, 0.9);
        ctx.stroke();
      }
    }
  },
};
