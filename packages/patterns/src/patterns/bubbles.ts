import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'sizeVariation',
    label: 'Size Variation',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates which fg color starts the cycling sequence; varies by seed.
  },
  {
    key: 'baseRadius',
    label: 'Bubble Size',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.4,
    // Fraction of cell width; 0.4 matches original hardcoded constant.
    advanced: true,
  },
  {
    key: 'jitterAmount',
    label: 'Scatter Amount',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
    // Amplitude of per-bubble position jitter as fraction of cell; 0.4 matches original constant.
    advanced: true,
  },
];

/**
 * Bubbles — multi-size filled circles scattered on a loose grid with
 * seeded size variation, giving a playful bubbly background.
 */
// scheme-mode: semantic
export const bubbles: PatternGenerator = {
  name: 'bubbles',
  displayName: 'Bubbles',
  description: 'Multi-size filled circles scattered across a loose grid for a bubbly background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const sizeVar = getParam(options, paramDefs, 'sizeVariation');
    const baseRadiusFactor = getParam(options, paramDefs, 'baseRadius');
    const jitterFactor = getParam(options, paramDefs, 'jitterAmount');
    const baseRadius = cell * baseRadiusFactor;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the bubble lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Jitter center position within the cell for organic scatter.
        const jitterX = (rand() - 0.5) * cell * jitterFactor;
        const jitterY = (rand() - 0.5) * cell * jitterFactor;
        const cx = col * cell + cell / 2 + jitterX + ox;
        const cy = row * cell + cell / 2 + jitterY + oy;

        // Size variation: bubbles range from (1-sizeVar) to (1+sizeVar) of baseRadius.
        const r = baseRadius * (1 - sizeVar + rand() * sizeVar * 2);

        if (cx + r < 0 || cx - r > width ||
            cy + r < 0 || cy - r > height) {
          idx++;
          continue;
        }

        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
