import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'columns',
    label: 'Columns',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'tiers',
    label: 'Tiers',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Temple gopuram — stepped tiered tower silhouettes in rows. Each motif is a
 * South-Indian gopuram: a stack of progressively narrower trapezoid tiers
 * topped by a rounded finial, rows alternate fg colors for the painted-tower look.
 */
// scheme-mode: semantic — bg + tier/finial colors from fg pool
export const templeGopuram: PatternGenerator = {
  name: 'temple-gopuram',
  displayName: 'Temple Gopuram',
  description: 'Stepped temple-gopuram tiered silhouettes in rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.max(1, Math.round(getParam(options, paramDefs, 'columns')));
    const tiers = Math.max(2, Math.round(getParam(options, paramDefs, 'tiers')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = width / columns / granularity;
    const cellH = cell * 1.4;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cellH);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const top = row * cellH + cellH * 0.12 + oy;
        const bottom = row * cellH + cellH * 0.95 + oy;
        if (cx < -cell || cx > width + cell ||
            bottom < -cellH || top > height + cellH) continue;

        const ci = Math.floor(rand() * fgColors.length);
        const tierCol = fgColors[(ci + colorOffset) % fgColors.length];
        const altCol = fgColors[(ci + colorOffset + 2) % fgColors.length];
        const finialCol = fgColors[(ci + colorOffset + 4) % fgColors.length];

        const towerH = bottom - top;
        const tierH = towerH / tiers;
        const baseHalf = cell * 0.46;
        const topHalf = cell * 0.12;

        // Draw tiers from bottom (widest) to top (narrowest).
        for (let t = 0; t < tiers; t++) {
          const yTop = bottom - (t + 1) * tierH;
          const yBot = bottom - t * tierH;
          const wBot = baseHalf + (topHalf - baseHalf) * (t / tiers);
          const wTop = baseHalf + (topHalf - baseHalf) * ((t + 1) / tiers);
          ctx.fillStyle = t % 2 === 0 ? tierCol : withAlpha(altCol, 0.92);
          ctx.beginPath();
          ctx.moveTo(cx - wBot, yBot);
          ctx.lineTo(cx + wBot, yBot);
          ctx.lineTo(cx + wTop, yTop);
          ctx.lineTo(cx - wTop, yTop);
          ctx.closePath();
          ctx.fill();
        }

        // Rounded finial (kalasha) on top.
        ctx.fillStyle = finialCol;
        ctx.beginPath();
        ctx.arc(cx, top - topHalf * 0.3, topHalf * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
