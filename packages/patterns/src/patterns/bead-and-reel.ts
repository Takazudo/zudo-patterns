import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rowDivisions', label: 'Row Divisions', min: 4, max: 20, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'beadRatio', label: 'Bead/Reel Ratio', min: 0.3, max: 0.85, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'reelCount', label: 'Reels Between Beads', min: 1, max: 3, step: 1, defaultValue: 2 },
  { type: 'toggle', key: 'shaded', label: 'Shaded Relief', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Bead-and-reel — the astragal molding of classical architecture: rows of
 * round beads (spheres) separated by elongated reel/spool shapes, drawn as
 * a horizontal banded relief. Each row is one astragal course.
 */
// scheme-mode: semantic — bg + bead/reel relief from fg pool
export const beadAndReel: PatternGenerator = {
  name: 'bead-and-reel',
  displayName: 'Bead and Reel',
  description: 'Classical astragal molding of round beads alternating with spool reels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowDivisions = getParam(options, paramDefs, 'rowDivisions');
    const beadRatio = getParam(options, paramDefs, 'beadRatio');
    const reelCount = Math.max(1, Math.round(getParam(options, paramDefs, 'reelCount')));
    const shaded = getParam(options, paramDefs, 'shaded');

    const rowHeight = (Math.max(width, height) / rowDivisions) / granularity;
    const unit = rowHeight; // bead diameter ~ row height
    const { ox, oy } = centeredGridOrigin(width, height, unit);
    const rows = Math.ceil(height / rowHeight) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowHeight + oy + rowHeight / 2;
      const swap = rand() < 0.5; // unconditional draw
      if (cy < -rowHeight || cy > height + rowHeight) continue;

      const beadColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const reelColor = fgColors[((row + 2) % fgColors.length + fgColors.length) % fgColors.length];

      let x = ox - unit * 2;
      let isBead = swap;
      const beadR = unit * 0.45 * (0.7 + beadRatio * 0.6);
      while (x < width + unit * 2) {
        if (isBead) {
          const bx = x + unit / 2;
          ctx.fillStyle = beadColor;
          ctx.beginPath();
          ctx.arc(bx, cy, beadR, 0, Math.PI * 2);
          ctx.fill();
          if (shaded === 1) {
            ctx.fillStyle = withAlpha(darken(beadColor, 0.45), 0.5);
            ctx.beginPath();
            ctx.arc(bx + beadR * 0.25, cy + beadR * 0.25, beadR * 0.6, 0, Math.PI * 2);
            ctx.fill();
          }
          x += unit;
          isBead = false;
        } else {
          for (let r = 0; r < reelCount; r++) {
            const rw = unit * 0.5;
            const rx = x + r * rw;
            ctx.fillStyle = reelColor;
            ctx.beginPath();
            // spool / reel: two flanges with a pinched waist
            ctx.moveTo(rx, cy - beadR * 0.9);
            ctx.lineTo(rx + rw, cy - beadR * 0.9);
            ctx.quadraticCurveTo(rx + rw * 0.5, cy, rx + rw, cy + beadR * 0.9);
            ctx.lineTo(rx, cy + beadR * 0.9);
            ctx.quadraticCurveTo(rx + rw * 0.5, cy, rx, cy - beadR * 0.9);
            ctx.closePath();
            ctx.fill();
          }
          x += unit * 0.5 * reelCount;
          isBead = true;
        }
      }
    }
  },
};
