import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    key: 'rings',
    label: 'Ring Count',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates which fg color starts the ring sequence in every cell.
  },
];

/**
 * Diamonds Nested — concentric diamonds drawn per tile cell.
 * Each tile contains multiple nested diamond rings cycling through fg colors.
 */
// scheme-mode: semantic
export const diamondsNested: PatternGenerator = {
  name: 'diamonds-nested',
  displayName: 'Diamonds Nested',
  description: 'Concentric nested diamonds per tile — rings of color inside each cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(8, Math.max(width, height) / getParam(options, paramDefs, 'cellSize'));
    const rings = Math.max(1, getParam(options, paramDefs, 'rings'));

    const hw = cellSize;  // half-width of outer diamond
    const hh = cellSize;  // half-height of outer diamond

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row half-cell offset is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, hw * 2);
    const { oy } = centeredGridOrigin(width, height, hh * 2);

    const cols = Math.ceil(width / (hw * 2)) + 4;
    const rows = Math.ceil(height / (hh * 2)) + 4;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * hw * 2 + ox + (r % 2 !== 0 ? hw : 0);
        const cy = r * hh * 2 + oy;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        // Draw rings from outermost to innermost (painter's order)
        for (let ring = 0; ring < rings; ring++) {
          const t = ring / rings;
          const rw = hw * (1 - t);
          const rh = hh * (1 - t);

          if (rw < 1 || rh < 1) continue;

          const colorIdx = (colorOffset + ring) % fgColors.length;
          ctx.fillStyle = fgColors[colorIdx];

          ctx.beginPath();
          ctx.moveTo(cx, cy - rh);
          ctx.lineTo(cx + rw, cy);
          ctx.lineTo(cx, cy + rh);
          ctx.lineTo(cx - rw, cy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
