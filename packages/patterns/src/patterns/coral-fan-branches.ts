import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'depth',
    label: 'Branch Depth',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'spread',
    label: 'Fan Spread',
    type: 'slider',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    key: 'shrink',
    label: 'Branch Shrink',
    type: 'slider',
    min: 0.55,
    max: 0.85,
    step: 0.02,
    defaultValue: 0.72,
  },
  colorOffsetParam(),
];

/**
 * Coral Fan Branches — sea-fan gorgonian coral: recursive forking branches that
 * splay outward into a fan, thinning at each generation, with small polyp
 * nodes at the branch tips. A row of fans grows up from the bottom edge.
 */
// scheme-mode: semantic — bg water + coral branches from fg pool
export const coralFanBranches: PatternGenerator = {
  name: 'coral-fan-branches',
  displayName: 'Coral Fan Branches',
  description: 'Recursive sea-fan coral branching upward with polyp tips',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const maxDepth = Math.round(getParam(options, paramDefs, 'depth'));
    const spread = getParam(options, paramDefs, 'spread');
    const shrink = getParam(options, paramDefs, 'shrink');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const spacing = (Math.min(width, height) / 2.2) / granularity;
    const baseLen = spacing * 0.55;
    const count = Math.ceil(width / spacing) + 4;

    ctx.lineCap = 'round';

    const drawBranch = (
      x: number,
      y: number,
      angle: number,
      len: number,
      depth: number,
      color: string,
    ): void => {
      const ex = x + Math.cos(angle) * len;
      const ey = y + Math.sin(angle) * len;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, depth * 0.6 * (spacing / 80));
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      if (depth <= 1) {
        // Polyp node at the tip.
        ctx.fillStyle = lighten(color, 0.3);
        ctx.beginPath();
        ctx.arc(ex, ey, Math.max(0.8, spacing * 0.02), 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      drawBranch(ex, ey, angle - spread, len * shrink, depth - 1, color);
      drawBranch(ex, ey, angle + spread, len * shrink, depth - 1, color);
    };

    for (let i = -2; i < count; i++) {
      // Consume rand() unconditionally for PRNG stability.
      const sway = (rand() * 2 - 1) * 0.2;
      const cIdx = Math.floor(rand() * fgColors.length);
      const x = i * spacing + spacing / 2;
      if (x < -spacing || x > width + spacing) continue;
      const color = fgColors[(cIdx + colorOffset) % fgColors.length];
      drawBranch(x, height + spacing * 0.1, -Math.PI / 2 + sway, baseLen, maxDepth, color);
    }
  },
};
