import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  granularityParam(),
  {
    // Number of star points of each pierced opening.
    key: 'starPoints',
    label: 'Star Points',
    type: 'slider',
    min: 5,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    // Pierced-opening radius as fraction of the cell (how much screen is cut away).
    key: 'pierceRatio',
    label: 'Pierce Ratio',
    type: 'slider',
    min: 0.3,
    max: 0.92,
    step: 0.02,
    defaultValue: 0.7,
  },
  {
    // Inner-notch depth of the star openings.
    key: 'notch',
    label: 'Notch Depth',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Pierced Jali Star — a solid latticed jali screen: a continuous foreground sheet
 * with star-shaped openings punched through at each grid cell to reveal the
 * background, the way a carved marble jali filters light. STATIC.
 */
// scheme-mode: semantic — fg screen sheet, bg shows through pierced star holes
export const piercedJaliStar: PatternGenerator = {
  name: 'pierced-jali-star',
  displayName: 'Pierced Jali Star',
  description: 'Solid latticed screen with star-shaped openings punched to reveal the ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const starPoints = Math.max(3, Math.round(getParam(options, paramDefs, 'starPoints')));
    const pierceRatio = getParam(options, paramDefs, 'pierceRatio');
    const notch = getParam(options, paramDefs, 'notch');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Screen sheet color (consume rand() for the sheet pick).
    const sheetPick = Math.floor(rand() * fgColors.length);
    const sheet = fgColors[sheetPick];

    // Lay the full screen sheet.
    ctx.fillStyle = sheet;
    ctx.fillRect(0, 0, width, height);

    const r = cell * 0.5 * pierceRatio;

    function starPath(cx: number, cy: number): void {
      ctx.beginPath();
      for (let i = 0; i < starPoints * 2; i++) {
        const a = (Math.PI * i) / starPoints - Math.PI / 2;
        const rr = i % 2 === 0 ? r : r * notch;
        const px = cx + Math.cos(a) * rr;
        const py = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }

    // Punch the star openings (fill with bg) and rim them.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Consume a rand() per cell for stable PRNG (used as a faint rim tint pick).
        const rimPick = Math.floor(rand() * fgColors.length);

        starPath(cx, cy);
        ctx.fillStyle = bg;
        ctx.fill();

        // Carved rim shadow around the opening.
        ctx.strokeStyle = withAlpha(darken(fgColors[rimPick], 0.4), 0.5);
        ctx.lineWidth = Math.max(0.5, cell * 0.02);
        ctx.stroke();
      }
    }
  },
};
