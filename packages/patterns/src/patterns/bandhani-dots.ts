import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'motifCols',
    label: 'Motif Columns',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'dotDensity',
    label: 'Dot Density',
    type: 'slider',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Bandhani dots — bandhani tie-dye fine dot clusters. Each grid cell holds a
 * diamond-shaped motif rendered as a field of small dots; dots inside the
 * diamond use a motif color, the rest a sparse background-tone speckle, for
 * the resist tie-dye look.
 */
// scheme-mode: semantic — bg + dot-cluster colors from fg pool
export const bandhaniDots: PatternGenerator = {
  name: 'bandhani-dots',
  displayName: 'Bandhani Dots',
  description: 'Tiny dots gathered into clusters that outline diamonds and floral shapes, echoing the pin-prick tie-dye of Indian Bandhani fabric.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const motifCols = Math.max(1, Math.round(getParam(options, paramDefs, 'motifCols')));
    const dotDensity = Math.max(2, Math.round(getParam(options, paramDefs, 'dotDensity')));
    const dotRadiusRatio = getParam(options, paramDefs, 'dotRadius');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = width / motifCols / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const base = Math.floor(rand() * fgColors.length);
    const step = cell / dotDensity;
    const dotR = Math.max(0.6, step * dotRadiusRatio);

    // Center the dot-cluster lattice so granularity scales symmetrically from the canvas center.
    const { ox: gridOx, oy: gridOy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * cell + gridOx;
        const oy = row * cell + gridOy;
        if (ox < -cell || ox > width + cell || oy < -cell || oy > height + cell) continue;

        const motifCol = fgColors[(base + colorOffset + ((col + row) % 2 === 0 ? 0 : 3)) % fgColors.length];
        const speckle = fgColors[(base + colorOffset + 5) % fgColors.length];
        const cx = ox + cell / 2;
        const cy = oy + cell / 2;

        for (let dy = 0; dy < dotDensity; dy++) {
          for (let dx = 0; dx < dotDensity; dx++) {
            const px = ox + (dx + 0.5) * step;
            const py = oy + (dy + 0.5) * step;
            // Diamond mask: |x|+|y| within radius.
            const manh = Math.abs(px - cx) + Math.abs(py - cy);
            const inside = manh < cell * 0.42;
            // consume rand unconditionally for stable jitter
            const j = rand();
            if (inside) {
              ctx.fillStyle = motifCol;
              ctx.beginPath();
              ctx.arc(px, py, dotR, 0, Math.PI * 2);
              ctx.fill();
            } else if (j > 0.55) {
              ctx.fillStyle = withAlpha(speckle, 0.5);
              ctx.beginPath();
              ctx.arc(px, py, dotR * 0.7, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    }
  },
};
