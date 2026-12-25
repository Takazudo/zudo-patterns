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
    defaultValue: 10,
  },
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the ring color cycling start position; varies by seed.
  },
  {
    key: 'outerRadius',
    label: 'Tile Fill',
    type: 'slider',
    min: 0.25,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.48,
    // Outer radius as fraction of cell; 0.48 matches original hardcoded constant.
    advanced: true,
  },
];

/**
 * Circles Concentric — each tile contains a set of concentric rings
 * (target / bullseye appearance), tiled in a regular grid.
 */
// scheme-mode: semantic
export const circlesConcentric: PatternGenerator = {
  name: 'circles-concentric',
  displayName: 'Circles Concentric',
  description: 'Grid of concentric rings (target / bullseye) tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const lw = getParam(options, paramDefs, 'lineWidth');
    const outerRadiusFactor = getParam(options, paramDefs, 'outerRadius');
    const outerRadius = cell * outerRadiusFactor;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + outerRadius < -cell || cx - outerRadius > width + cell ||
            cy + outerRadius < -cell || cy - outerRadius > height + cell) continue;

        for (let ring = 0; ring < ringCount; ring++) {
          const r = outerRadius * ((ring + 1) / ringCount);
          ctx.strokeStyle = pick(col + row + ring);
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
