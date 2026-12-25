import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 5,
    max: 26,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'plusSize',
    label: 'Plus Arm Length',
    min: 0.15,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'plusWidth',
    label: 'Plus Stroke Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'railAlpha',
    label: 'Rail Opacity',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.2,
    advanced: true,
  },
];

/**
 * Plus-node lattice — a plus/cross glyph at every lattice node, connected by faint
 * rail lines (a Vicsek-style plus lattice). Plus glyphs drawn unconditionally.
 */
// scheme-mode: semantic
export const plusNodeLattice: PatternGenerator = {
  name: 'plus-node-lattice',
  displayName: 'Plus Node Lattice',
  description: 'A plus/cross glyph at every lattice node joined by faint rail lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const plusSize = getParam(options, paramDefs, 'plusSize');
    const plusWidth = getParam(options, paramDefs, 'plusWidth');
    const railAlpha = getParam(options, paramDefs, 'railAlpha');

    const cell = Math.max(width, height) / (divisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for plus vs rail color.
    const pick = Math.floor(rand() * fgColors.length);
    const plusColor = fgColors[pick % fgColors.length];
    const railColor = withAlpha(fgColors[(pick + 1) % fgColors.length] ?? plusColor, railAlpha);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const arm = cell * plusSize;

    ctx.setLineDash([]);

    // Faint rails (always drawn).
    ctx.strokeStyle = railColor;
    ctx.lineWidth = 1;
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Plus glyphs at every node.
    ctx.strokeStyle = plusColor;
    ctx.lineWidth = plusWidth;
    ctx.lineCap = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -arm || x > width + arm || y < -arm || y > height + arm) continue;
        ctx.beginPath();
        ctx.moveTo(x - arm, y);
        ctx.lineTo(x + arm, y);
        ctx.moveTo(x, y - arm);
        ctx.lineTo(x, y + arm);
        ctx.stroke();
      }
    }
  },
};
