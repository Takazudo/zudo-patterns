import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'scrollTurns',
    label: 'Scroll Turns',
    type: 'slider',
    min: 1.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.6,
  },
  {
    // Stroke thickness of the dragon-tail scroll as fraction of cell.
    key: 'tailWidth',
    label: 'Tail Width',
    type: 'slider',
    min: 0.02,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.07,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Dragestil scrollwork — Norwegian "dragon style" foliate scrolls: each cell
 * grows a pair of opposed logarithmic-spiral tendrils (the dragon tails) that
 * curl out of opposite corners, evoking the carved volutes of stave-church and
 * National-Romantic dragestil ornament. A mirrored handedness chains them.
 */
// scheme-mode: semantic — bg + scroll tendril colors from fg pool
export const dragestilScrollwork: PatternGenerator = {
  name: 'dragestil-scrollwork',
  displayName: 'Dragestil Scrollwork',
  description: 'Norwegian dragon-style opposed foliate scroll tendrils',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const scrollTurns = getParam(options, paramDefs, 'scrollTurns');
    const tailWidthFactor = getParam(options, paramDefs, 'tailWidth');

    // Unconditional rand: global spiral tightness jitter seed.
    const tightness = 0.16 + rand() * 0.06;

    const tailWidth = cell * tailWidthFactor;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const totalAngle = scrollTurns * Math.PI * 2;
    const segs = Math.max(12, Math.ceil(scrollTurns * 16));

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const flip = ((row + col) & 1) === 0 ? 1 : -1;
        const color = fgColors[Math.abs(row * 2 + col) % fgColors.length];

        // Two opposed scrolls rooted at opposite corners of the cell.
        for (let s = 0; s < 2; s++) {
          const dir = s === 0 ? 1 : -1;
          const rootX = s === 0 ? x0 : x0 + cell;
          const rootY = s === 0 ? y0 : y0 + cell;
          const maxR = cell * 0.46;

          ctx.strokeStyle = s === 0 ? color : withAlpha(lighten(color, 0.25), 0.85);
          ctx.lineWidth = tailWidth;
          ctx.beginPath();
          for (let i = 0; i <= segs; i++) {
            const t = i / segs;
            const ang = t * totalAngle * dir * flip;
            const rad = maxR * Math.exp(-tightness * t * scrollTurns * 2);
            const px = rootX + (maxR - rad) * dir + Math.cos(ang) * rad;
            const py = rootY + (maxR - rad) * dir + Math.sin(ang) * rad;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }
    }
  },
};
