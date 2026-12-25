import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'spread',
    label: 'Branch Spread',
    type: 'slider',
    min: 0.2,
    max: 1.0,
    step: 0.02,
    defaultValue: 0.5,
  },
  {
    key: 'maxDepth',
    label: 'Branch Depth',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'shrinkage',
    label: 'Branch Shrinkage',
    type: 'slider',
    min: 0.5,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.72,
  },
  colorOffsetParam(),
];

/**
 * Coral Branch — recursive dendrite growth seeded from the bottom of each
 * tile, splitting into two thinning branches at each level, evoking coral or
 * frost-crystal growth. Recursion is hard-capped by depth.
 */
// scheme-mode: semantic — bg + branch strokes from fg pool
export const coralBranch: PatternGenerator = {
  name: 'coral-branch',
  displayName: 'Coral Branch',
  description: 'Recursive branching coral / dendrite growth tiled across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spread = getParam(options, paramDefs, 'spread');
    const maxDepth = Math.round(getParam(options, paramDefs, 'maxDepth'));
    const shrinkage = getParam(options, paramDefs, 'shrinkage');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 2) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    // Hard budget on total recursive segments relative to canvas area.
    let budget = width * height;

    const grow = (
      x: number,
      y: number,
      angle: number,
      len: number,
      depth: number,
      color: string,
    ): void => {
      if (depth <= 0 || len < 1 || budget <= 0) return;
      budget--;
      const nx = x + Math.cos(angle) * len;
      const ny = y + Math.sin(angle) * len;
      ctx.strokeStyle = withAlpha(color, 0.4 + 0.6 * (depth / maxDepth));
      ctx.lineWidth = Math.max(0.5, len * 0.18);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      const nextLen = len * shrinkage;
      grow(nx, ny, angle - spread, nextLen, depth - 1, color);
      grow(nx, ny, angle + spread, nextLen, depth - 1, color);
    };

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const baseY = r * cell + cell;
        // Consume rand() unconditionally for PRNG stability.
        const wobble = (rand() - 0.5) * 0.3;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || baseY < -cell || baseY > height + cell) continue;
        grow(cx, baseY, -Math.PI / 2 + wobble, cell * 0.42, maxDepth, fgColors[(colorIdx + colorOffset) % fgColors.length]);
      }
    }
  },
};
