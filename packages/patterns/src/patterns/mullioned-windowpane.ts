import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of windowpane cells across the shorter canvas axis.
  { type: 'slider', key: 'panes', label: 'Panes', min: 3, max: 14, step: 1, defaultValue: 6 },
  // Thickness of the heavy mullion bars that frame each pane.
  { type: 'slider', key: 'mullion', label: 'Mullion Weight', min: 2, max: 14, step: 1, defaultValue: 6 },
  // Thickness of the thin glazing-bar that splits each pane into quarters.
  { type: 'slider', key: 'glazing', label: 'Glazing Bar', min: 1, max: 6, step: 1, defaultValue: 2 },
  granularityParam({ label: 'Pane Scale' }),
];

/**
 * Mullioned Windowpane — a window-grille lattice of square panes framed by heavy
 * mullion bars, each pane further split into quarters by a thin glazing bar. The
 * double-weight crossing (thick frame + thin internal cross) reads as leaded glass.
 */
// scheme-mode: semantic — bg field with mullion + glazing bars drawn from the fg pool
export const mullionedWindowpane: PatternGenerator = {
  name: 'mullioned-windowpane',
  displayName: 'Mullioned Windowpane',
  description: 'Square window panes framed by heavy mullions with thin internal glazing crosses',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const panes = getParam(options, paramDefs, 'panes');
    const mullion = getParam(options, paramDefs, 'mullion');
    const glazing = getParam(options, paramDefs, 'glazing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / panes) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const mullionColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const glazingColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Thin glazing crosses first (under the heavy mullions).
    ctx.fillStyle = withAlpha(glazingColor, 0.7);
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox + cell / 2;
      if (x < -cell || x > width + cell) continue;
      ctx.fillRect(x - glazing / 2, 0, glazing, height);
    }
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy + cell / 2;
      if (y < -cell || y > height + cell) continue;
      ctx.fillRect(0, y - glazing / 2, width, glazing);
    }

    // Heavy mullion bars on the pane boundaries.
    ctx.fillStyle = mullionColor;
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      if (x < -cell || x > width + cell) continue;
      ctx.fillRect(x - mullion / 2, 0, mullion, height);
    }
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      if (y < -cell || y > height + cell) continue;
      ctx.fillRect(0, y - mullion / 2, width, mullion);
    }
  },
};
