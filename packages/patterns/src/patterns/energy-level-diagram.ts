import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'columnDivisions', label: 'Column Divisions', min: 2, max: 10, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'levelsPerColumn', label: 'Levels per Column', min: 3, max: 12, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'levelWidth', label: 'Level Width', min: 2, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'transitionChance', label: 'Transition Density', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  granularityParam(),
];

/**
 * Energy Level Diagram — stacked horizontal energy levels per column with
 * electron occupancy dots and arrowed transitions between levels.
 *
 * Each column is an atomic/molecular term scheme: horizontal level bars rise up
 * the column, dots mark occupied states, and vertical arrows show absorption /
 * emission transitions between two levels.
 */
// scheme-mode: semantic — bg + levels/transitions from fg pool
export const energyLevelDiagram: PatternGenerator = {
  name: 'energy-level-diagram',
  displayName: 'Energy Level Diagram',
  description: 'Stacked energy levels with occupancy dots and transition arrows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columnDivisions = getParam(options, paramDefs, 'columnDivisions');
    const levelsPerColumn = getParam(options, paramDefs, 'levelsPerColumn');
    const levelWidth = getParam(options, paramDefs, 'levelWidth');
    const transitionChance = getParam(options, paramDefs, 'transitionChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / columnDivisions) / granularity;
    const { ox } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;

    const barLen = cell * 0.7;
    const padTop = cell * 0.12;
    const usableH = height - padTop * 2;
    const levelGap = usableH / levelsPerColumn;

    for (let col = -2; col < cols; col++) {
      const cx = col * cell + ox + cell * 0.5;

      // per-column unconditional draws to keep PRNG stable
      const fromIdx = Math.floor(rand() * levelsPerColumn);
      const toIdx = Math.floor(rand() * levelsPerColumn);
      const rTrans = rand();
      const baseColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      if (cx < -cell || cx > width + cell) continue;

      const levelY = (i: number) => padTop + usableH - (i + 0.5) * levelGap;

      // level bars + occupancy dots
      for (let i = 0; i < levelsPerColumn; i++) {
        const y = levelY(i);
        const color = fgColors[i % fgColors.length];
        ctx.strokeStyle = withAlpha(color, 0.9);
        ctx.lineWidth = levelWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - barLen / 2, y);
        ctx.lineTo(cx + barLen / 2, y);
        ctx.stroke();

        // occupancy: lower levels filled, decreasing toward the top
        const occupied = i < Math.ceil(levelsPerColumn * 0.6);
        if (occupied) {
          ctx.fillStyle = withAlpha(color, 1);
          const dotR = Math.max(1.2, levelWidth * 0.7);
          ctx.beginPath();
          ctx.arc(cx - barLen * 0.18, y, dotR, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(cx + barLen * 0.18, y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // transition arrow between two distinct levels
      if (rTrans < transitionChance && fromIdx !== toIdx) {
        const y0 = levelY(fromIdx);
        const y1 = levelY(toIdx);
        ctx.strokeStyle = withAlpha(baseColor, 0.85);
        ctx.lineWidth = Math.max(1, levelWidth * 0.5);
        ctx.beginPath();
        ctx.moveTo(cx, y0);
        ctx.lineTo(cx, y1);
        ctx.stroke();

        // arrowhead at the destination
        const dir = y1 < y0 ? -1 : 1;
        const ah = Math.max(3, cell * 0.05);
        ctx.beginPath();
        ctx.moveTo(cx, y1);
        ctx.lineTo(cx - ah * 0.6, y1 - dir * ah);
        ctx.lineTo(cx + ah * 0.6, y1 - dir * ah);
        ctx.closePath();
        ctx.fillStyle = withAlpha(baseColor, 0.85);
        ctx.fill();
      }
    }
  },
};
