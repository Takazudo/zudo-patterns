import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lighten, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
  {
    // Number of concentric stepped tiers inside each squinch cell.
    key: 'tiers',
    label: 'Squinch Tiers',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    // Per-tier shrink ratio — how much each nested niche steps inward.
    key: 'stepRatio',
    label: 'Step Ratio',
    type: 'slider',
    min: 0.55,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.74,
  },
  {
    // Tier-to-tier brightening, simulating light catching each stepped corbel.
    key: 'shade',
    label: 'Shade Step',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
    advanced: true,
  },
];

/**
 * Muqarnas Squinch — a grid of corbelled squinch cells, each rendered as a stack
 * of concentric nested quarter-arch niches stepping inward and brightening tier by
 * tier to fake the carved, light-catching depth of muqarnas vaulting. STATIC.
 */
// scheme-mode: semantic — bg + stepped niche colors from fg pool
export const muqarnasSquinch: PatternGenerator = {
  name: 'muqarnas-squinch',
  displayName: 'Muqarnas Squinch',
  description: 'Grid of corbelled squinch cells with concentric stepped niches and shaded depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const tiers = Math.max(2, Math.round(getParam(options, paramDefs, 'tiers')));
    const stepRatio = getParam(options, paramDefs, 'stepRatio');
    const shade = getParam(options, paramDefs, 'shade');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const base = fgColors[pick];
        const cx = x + cell / 2;
        // Niche apex alternates up/down per cell column for a tessellating muqarnas feel.
        const flip = (col + row) % 2 === 0;
        const apexY = flip ? y : y + cell;

        // Draw nested stepped niches back-to-front (largest first).
        let size = cell;
        for (let t = 0; t < tiers; t++) {
          const half = size / 2;
          const color = lighten(base, shade * t);
          ctx.beginPath();
          // A pointed-arch / fan niche: two base corners to the apex.
          const topY = flip ? apexY + (cell - size) / 2 : apexY - (cell - size) / 2;
          ctx.moveTo(cx - half, flip ? y + cell - (cell - size) / 2 : y + (cell - size) / 2);
          ctx.lineTo(cx, topY);
          ctx.lineTo(cx + half, flip ? y + cell - (cell - size) / 2 : y + (cell - size) / 2);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
          // Shadow seam along the niche base edge.
          ctx.strokeStyle = withAlpha(darken(base, 0.4), 0.4);
          ctx.lineWidth = Math.max(0.5, cell * 0.012);
          ctx.stroke();
          size *= stepRatio;
        }
      }
    }
  },
};
