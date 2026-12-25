import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 26,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    // Inset of the inner meander hook as a fraction of the cell.
    key: 'hookInset',
    label: 'Hook Inset',
    type: 'slider',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Step fret meander — a continuous Greek-key / step-fret border running as a
 * full-field tessellation: each cell carries a right-angled meander hook whose
 * open ends butt against its neighbours so the line reads as one unbroken
 * labyrinth band, the shared substrate of Nordic and Celtic key ornament.
 */
// scheme-mode: semantic — bg + meander key-line colors from fg pool
export const stepFretMeander: PatternGenerator = {
  name: 'step-fret-meander',
  displayName: 'Step Fret Meander',
  description: 'Continuous Greek-key stepped meander labyrinth band',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const hookInset = getParam(options, paramDefs, 'hookInset');

    // Unconditional rand: global meander color-phase seed.
    const colorPhase = Math.floor(rand() * fgColors.length);

    const inset = cell * hookInset;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = lineWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Banding by row keeps the labyrinth legible; phase rotates colors.
        const color = fgColors[(Math.abs(row) + colorPhase) % fgColors.length];
        ctx.strokeStyle = color;

        // Orientation rotates by 90deg per cell so hooks chain into the next.
        const orient = ((row + col) & 3);
        ctx.save();
        ctx.translate(x + cell / 2, y + cell / 2);
        ctx.rotate((orient * Math.PI) / 2);
        ctx.translate(-cell / 2, -cell / 2);

        // A stepped meander hook: enters from the left edge, spirals inward,
        // and exits the bottom edge — meeting the neighbour cell's opening.
        ctx.beginPath();
        ctx.moveTo(0, cell / 2);
        ctx.lineTo(cell - inset, cell / 2);
        ctx.lineTo(cell - inset, inset);
        ctx.lineTo(inset, inset);
        ctx.lineTo(inset, cell - inset);
        ctx.lineTo(cell / 2, cell - inset);
        ctx.lineTo(cell / 2, cell);
        ctx.stroke();

        ctx.restore();

        // Faint joint dot at the cell corner ties bands together.
        ctx.fillStyle = withAlpha(color, 0.25);
        ctx.beginPath();
        ctx.arc(x, y, lineWidth * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
