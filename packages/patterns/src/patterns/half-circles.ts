import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Starting offset into the shuffled fg color cycle; varies by seed.
  },
  {
    key: 'discRadius',
    label: 'Disc Size',
    type: 'slider',
    min: 0.3,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.5,
    // Disc radius as fraction of cell width; 0.5 matches original hardcoded constant (cell*0.5).
    advanced: true,
  },
];

/**
 * Half Circles — alternating rows of up-facing and down-facing half-disc fills,
 * producing a rhythmic scallop-like pattern with clean edges between rows.
 */
// scheme-mode: semantic
export const halfCircles: PatternGenerator = {
  name: 'half-circles',
  displayName: 'Half Circles',
  description: 'Alternating up/down half-disc rows for a rhythmic scallop-like background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const discRadiusFactor = getParam(options, paramDefs, 'discRadius');
    const radius = cell * discRadiusFactor;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / (radius)) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    // Column axis uses cell spacing; row axis uses radius (half-circle height).
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, radius);

    for (let row = -2; row < rows; row++) {
      // Alternate: even rows face up, odd rows face down.
      const facingUp = row % 2 === 0;
      const cy = row * radius + oy;

      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;

        if (cx + radius < 0 || cx - radius > width ||
            cy + radius < 0 || cy - radius > height) continue;

        ctx.fillStyle = pick(col + row);
        ctx.beginPath();
        if (facingUp) {
          // Semi-circle with flat edge at bottom, arc on top.
          ctx.arc(cx, cy, radius, Math.PI, 0);
        } else {
          // Semi-circle with flat edge at top, arc on bottom.
          ctx.arc(cx, cy, radius, 0, Math.PI);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
