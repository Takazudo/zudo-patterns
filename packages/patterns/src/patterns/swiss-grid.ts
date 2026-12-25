import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'columns',
    label: 'Columns',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales the module grid count.
  granularityParam(),
  {
    key: 'fillRatio',
    label: 'Fill Ratio',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.35,
    advanced: true,
  },
  {
    key: 'ruleWeight',
    label: 'Rule Weight',
    type: 'slider',
    min: 0,
    max: 4,
    step: 0.5,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * swiss-grid — Swiss / International Typographic style: a strict modular grid
 * with thin rules and bold rectangular bars filling random cells. Calm,
 * disciplined color blocking aligned to a hard grid.
 */
// scheme-mode: semantic — bg + grid bars and rules from fg pool
export const swissGrid: PatternGenerator = {
  name: 'swiss-grid',
  displayName: 'Swiss Grid',
  description: 'Strict modular layout of thin grid lines and bold rectangular color blocks, in Swiss typographic style',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.max(2, Math.round(getParam(options, paramDefs, 'columns') / granularity));
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const ruleWeight = getParam(options, paramDefs, 'ruleWeight');

    const cell = width / columns;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Thin grid rules first (consume a rand draw for a rule color choice).
    const ruleColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    if (ruleWeight > 0) {
      ctx.strokeStyle = ruleColor;
      ctx.lineWidth = ruleWeight;
      ctx.beginPath();
      for (let c = 0; c <= columns + 4; c++) {
        const x = c * cell + ox;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let r = 0; r <= rows; r++) {
        const y = r * cell + oy;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }

    // Bold bars / blocks filling random cells, sometimes spanning multiple cells.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < columns + 4; col++) {
        const fill = rand();
        const span = 1 + Math.floor(rand() * 3); // 1..3 cells wide
        const horiz = rand() < 0.5;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (fill > fillRatio) continue;

        const x = col * cell + ox;
        const y = row * cell + oy;
        const w = horiz ? cell * span : cell;
        const h = horiz ? cell : cell * span;

        if (x > width || y > height || x + w < 0 || y + h < 0) continue;

        // Inset slightly so the grid rules show as gutters.
        const inset = cell * 0.06;
        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.fillRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
      }
    }
  },
};
