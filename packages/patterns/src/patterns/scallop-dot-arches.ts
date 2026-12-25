import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of arch cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  // Number of dots strung along each scallop arch.
  { type: 'slider', key: 'dotCount', label: 'Dot Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  // Dot radius as a fraction of the dot spacing.
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.1, max: 0.5, step: 0.02, defaultValue: 0.3 },
  // Granularity scales the arch size (tiling).
  granularityParam({ label: 'Arch Size' }),
];

/**
 * Scallop Dot Arches — rows of scallop arches whose curves are picked out by
 * strings of evenly-spaced dots, like a beaded scalloped trim.
 */
// scheme-mode: minimal-2 — bg + one fg dot color
export const scallopDotArches: PatternGenerator = {
  name: 'scallop-dot-arches',
  displayName: 'Scallop Dot Arches',
  description: 'Rows of scallop arches picked out by strings of beaded dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const dotCount = Math.round(getParam(options, paramDefs, 'dotCount'));
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    ctx.fillStyle = fgColors[pick % fgColors.length];

    const cell = (width / cellCount) * granularity;
    const radius = cell * 0.5;
    const stepY = cell * 0.55;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const dotR = (radius / dotCount) * dotSize * Math.PI;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * stepY + oy;
      const stagger = (row & 1) === 0 ? 0 : radius;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + radius + stagger;
        if (cx < -cell || cx > width + cell || y < -cell || y > height + cell) continue;
        for (let d = 0; d <= dotCount; d++) {
          const ang = Math.PI + (Math.PI * d) / dotCount;
          const dx = cx + Math.cos(ang) * radius;
          const dy = y + Math.sin(ang) * radius;
          ctx.beginPath();
          ctx.arc(dx, dy, dotR, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }
  },
};
