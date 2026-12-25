import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 7,
    modulationProfile: 'structural',
  },
  {
    key: 'columns',
    label: 'Columns',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'lean',
    label: 'Branch Lean',
    type: 'slider',
    min: 0.15,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 11;

// scheme-mode: indexed — recursion level chooses the fg color band
export const pythagorasOrchard: PatternGenerator = {
  name: 'pythagoras-orchard',
  displayName: 'Pythagoras Orchard',
  description: 'A row of Pythagoras trees — squares branching into leaning square pairs like an orchard canopy',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const columns = Math.max(1, Math.round(getParam(options, paramDefs, 'columns')));
    const lean = getParam(options, paramDefs, 'lean');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      2,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    // Split angle from lean: 0.5 = symmetric 45°, off-center leans the tree.
    const theta = lean * (Math.PI / 2);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const colorBase = Math.floor(colorStart);

    // Draw a square given its bottom-left corner and the rightward edge vector.
    const drawTree = (
      x: number,
      y: number,
      ex: number,
      ey: number,
      level: number,
    ): void => {
      if (level <= 0) return;
      // Perpendicular (upward) vector for the square's height.
      const ux = ey;
      const uy = -ex;
      const x2 = x + ex;
      const y2 = y + ey;
      const x3 = x2 + ux;
      const y3 = y2 + uy;
      const x4 = x + ux;
      const y4 = y + uy;
      ctx.fillStyle = fgColors[(colorBase + (depth - level)) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x3, y3);
      ctx.lineTo(x4, y4);
      ctx.closePath();
      ctx.fill();

      // Apex of the triangle on top edge (x4->x3), splitting into two children.
      const apexX = x4 + ex * (cosT * cosT) - ey * (cosT * sinT);
      const apexY = y4 + ey * (cosT * cosT) + ex * (cosT * sinT);
      // Left child edge: x4 -> apex
      drawTree(x4, y4, apexX - x4, apexY - y4, level - 1);
      // Right child edge: apex -> x3
      drawTree(apexX, apexY, x3 - apexX, y3 - apexY, level - 1);
    };

    const colW = width / columns;
    for (let c = 0; c < columns; c++) {
      const base = Math.min(colW, height) * 0.18;
      const cx = (c + 0.5) * colW;
      drawTree(cx - base / 2, height - 2, base, 0, depth);
    }
  },
};
