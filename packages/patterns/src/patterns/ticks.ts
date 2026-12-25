import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'angle',
    label: 'Tick Angle',
    type: 'slider',
    min: -60,
    max: 60,
    step: 5,
    defaultValue: 30,
  },
  {
    // Tick length as a fraction of cell size — controls how long each mark extends.
    key: 'tickLength',
    label: 'Tick Length',
    type: 'slider',
    min: 0.2,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    // Stroke width as a fraction of cell size — controls how thick each tick is.
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.05,
    defaultValue: 0.1,
    advanced: true,
  },
];

/**
 * Ticks — a regular grid of small angled tick / dash marks.
 * Each cell has a single short stroke at a consistent angle, like a hatching pattern.
 */
// scheme-mode: semantic
export const ticks: PatternGenerator = {
  name: 'ticks',
  displayName: 'Ticks',
  description: 'Grid of small angled tick marks — uniform hatching at a set angle',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const angleDeg = getParam(options, paramDefs, 'angle');
    const tickLengthFrac = getParam(options, paramDefs, 'tickLength');
    const strokeWidthFrac = getParam(options, paramDefs, 'strokeWidth');

    // ~14 tiles across at g=1 — dense tick field
    const cell = (Math.max(width, height) / 14) * g;
    const tickLen = cell * tickLengthFrac;
    const strokeW = Math.max(1, cell * strokeWidthFrac);
    const angleRad = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(angleRad) * tickLen * 0.5;
    const dy = Math.sin(angleRad) * tickLen * 0.5;

    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the tick lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        ctx.strokeStyle = fgColors[wrapIndex(row * 2 + col, fgColors.length)];
        ctx.beginPath();
        ctx.moveTo(cx - dx, cy - dy);
        ctx.lineTo(cx + dx, cy + dy);
        ctx.stroke();
      }
    }
  },
};
