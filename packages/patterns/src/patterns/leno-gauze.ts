import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'openness',
    label: 'Openness',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
];

/**
 * Leno Gauze Twist — paired warp threads crossing in figure-eights around each weft.
 * Open gauze structure with locked crossings forming a stable net.
 */
// scheme-mode: minimal-2
export const lenoGauze: PatternGenerator = {
  name: 'leno-gauze',
  displayName: 'Leno Gauze Twist',
  description: 'An open leno gauze where paired warp threads twist around each weft, locking the sheer cloth into a stable net of figure-eight crossed doups.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const openness = getParam(options, paramDefs, 'openness');

    const gridSpacing = Math.max(8, Math.round((Math.min(width, height) / 10) / granularity));
    const threadW = Math.max(1, Math.round(gridSpacing * 0.12));
    const gapSize = gridSpacing * openness; // open space between thread pairs
    const { ox, oy } = centeredGridOrigin(width, height, gridSpacing);

    const fg = fgColors[0];
    const fgDark = darken(fg, 0.8);

    const cols = Math.ceil(width / gridSpacing) + 4;
    const rows = Math.ceil(height / gridSpacing) + 4;

    // Draw weft (horizontal) threads
    ctx.strokeStyle = fg;
    ctx.lineWidth = threadW;
    ctx.lineCap = 'round';
    for (let row = -2; row < rows; row++) {
      const y = row * gridSpacing + oy;
      if (y < -gridSpacing || y > height + gridSpacing) continue;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Draw twisted warp pairs between weft rows
    for (let col = -2; col < cols; col++) {
      const pairCx = col * gridSpacing + ox; // center of warp pair

      for (let row = -2; row < rows; row++) {
        const y0 = row * gridSpacing + oy;       // top weft
        const y1 = (row + 1) * gridSpacing + oy; // bottom weft
        const midY = (y0 + y1) / 2;

        if (y1 < -gridSpacing || y0 > height + gridSpacing) continue;

        // Warp A: starts left of center at top, crosses to right at bottom
        const warpOffset = gapSize * 0.25;
        const leftX = pairCx - warpOffset;
        const rightX = pairCx + warpOffset;

        // Draw warp A (behind — draw first)
        ctx.strokeStyle = fgDark;
        ctx.lineWidth = threadW;
        ctx.beginPath();
        ctx.moveTo(rightX, y0);
        ctx.quadraticCurveTo(pairCx, midY, leftX, y1);
        ctx.stroke();

        // Draw warp B (in front — draw second)
        ctx.strokeStyle = fg;
        ctx.lineWidth = threadW;
        ctx.beginPath();
        ctx.moveTo(leftX, y0);
        ctx.quadraticCurveTo(pairCx, midY, rightX, y1);
        ctx.stroke();

        // Small crossing point highlight where they cross at midY
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(pairCx, midY, threadW * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
