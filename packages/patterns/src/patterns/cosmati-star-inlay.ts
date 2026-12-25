import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 3, max: 14, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'points', label: 'Star Points', min: 5, max: 12, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'innerRatio', label: 'Inner Ratio', min: 0.25, max: 0.7, step: 0.05, defaultValue: 0.42 },
  { type: 'toggle', key: 'frame', label: 'Inlay Frame', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Cosmati star inlay — the geometric marble stonework of medieval Roman
 * Cosmatesque pavements: a grid of multi-pointed inlay stars set in framed
 * panels, each star a different palette stone. Static tessellation.
 */
// scheme-mode: semantic — bg + inlay stars + frames from fg pool
export const cosmatiStarInlay: PatternGenerator = {
  name: 'cosmati-star-inlay',
  displayName: 'Cosmati Star Inlay',
  description: 'Cosmatesque pavement grid of multi-pointed inlay stars in framed panels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const points = Math.max(5, Math.round(getParam(options, paramDefs, 'points')));
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const frame = getParam(options, paramDefs, 'frame');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const rows = Math.ceil(height / cell) + 4;
    const cols = Math.ceil(width / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const spin = rand() * Math.PI * 2; // unconditional draw per cell
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const stoneIdx = ((row * 3 + col) % fgColors.length + fgColors.length) % fgColors.length;
        const stone = fgColors[stoneIdx];
        const frameColor = fgColors[((row + col + 1) % fgColors.length + fgColors.length) % fgColors.length];

        if (frame === 1) {
          ctx.strokeStyle = withAlpha(frameColor, 0.7);
          ctx.lineWidth = Math.max(0.6, cell * 0.05 / granularity);
          ctx.strokeRect(x + cell * 0.06, y + cell * 0.06, cell * 0.88, cell * 0.88);
        }

        const rOuter = cell * 0.4;
        const rInner = rOuter * innerRatio;
        ctx.fillStyle = stone;
        ctx.beginPath();
        for (let p = 0; p < points * 2; p++) {
          const ang = spin + (p * Math.PI) / points;
          const r = p % 2 === 0 ? rOuter : rInner;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        // central boss stone
        ctx.fillStyle = withAlpha(frameColor, 0.9);
        ctx.beginPath();
        ctx.arc(cx, cy, rInner * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
