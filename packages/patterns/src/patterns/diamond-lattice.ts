import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const STROKE_COLOR_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  {
    key: 'strokeColorIndex',
    label: 'Stroke Color',
    type: 'select',
    options: STROKE_COLOR_OPTIONS,
    defaultValue: 0,
    // Picks which fg color index (0-6) draws the lattice lines; default 0 matches the previous hardcoded fgColors[0].
  },
];

/**
 * Diamond Lattice — outline diamond net drawn as a grid of diamond outlines.
 * Each diamond is drawn as stroked outline only, forming a net/lattice pattern.
 */
// scheme-mode: semantic
export const diamondLattice: PatternGenerator = {
  name: 'diamond-lattice',
  displayName: 'Diamond Lattice',
  description: 'Outline diamond net — stroked diamond grid on a solid background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(4, Math.max(width, height) / getParam(options, paramDefs, 'cellSize'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const hw = cellSize;
    const hh = cellSize;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row half-cell offset is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, hw * 2);
    const { oy } = centeredGridOrigin(width, height, hh);

    const cols = Math.ceil(width / hw) + 4;
    const rows = Math.ceil(height / hh) + 4;

    // Draw a single stroke color for clean lattice look
    const strokeColorIndex = getParam(options, paramDefs, 'strokeColorIndex');
    const strokeColor = fgColors[strokeColorIndex % fgColors.length];
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * hw * 2 + ox + (r % 2 !== 0 ? hw : 0);
        const cy = r * hh + oy;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
      }
    }

    ctx.stroke();
  },
};
