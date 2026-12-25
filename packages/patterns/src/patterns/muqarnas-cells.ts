import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'tiers',
    label: 'Niche Tiers',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'shade',
    label: 'Step Shading',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Muqarnas Cells — stepped honeycomb muqarnas niche cells (nested arches).
 * Each cell paints a half-hexagon niche with concentric stepped arch tiers,
 * shaded back-to-front so the nested arches read as recessed honeycomb cells.
 */
// scheme-mode: semantic — bg + niche colors from fg pool
export const muqarnasCells: PatternGenerator = {
  name: 'muqarnas-cells',
  displayName: 'Muqarnas Cells',
  description: 'Stepped honeycomb muqarnas niche cells with nested recessed arches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tiers = Math.round(getParam(options, paramDefs, 'tiers'));
    const shade = getParam(options, paramDefs, 'shade');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.max(width, height) / 7) / granularity;
    const vSpace = cell * 0.86;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / vSpace) + 4;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, vSpace);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Honeycomb offset on odd rows.
        const offX = (row & 1) ? cell / 2 : 0;
        const cx = col * cell + offX + cell / 2 + ox;
        const cy = row * vSpace + cell / 2 + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const base = fgColors[(colorIdx + colorOffset) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Nested stepped arches: draw outer (back) to inner (front).
        for (let t = 0; t < tiers; t++) {
          const f = 1 - t / tiers;
          const r = cell * 0.48 * f;
          const depthShade = (t / Math.max(1, tiers - 1)) * shade;
          const col2 = t % 2 === 0 ? darken(base, depthShade) : lighten(base, depthShade * 0.6);

          ctx.beginPath();
          // Pointed-arch niche: arc top + straight sides forming a hood.
          const topY = cy - r;
          ctx.moveTo(cx - r, cy + r * 0.4);
          ctx.lineTo(cx - r, cy - r * 0.1);
          ctx.quadraticCurveTo(cx - r, topY, cx, topY);
          ctx.quadraticCurveTo(cx + r, topY, cx + r, cy - r * 0.1);
          ctx.lineTo(cx + r, cy + r * 0.4);
          ctx.closePath();
          ctx.fillStyle = col2;
          ctx.fill();
        }

        // Inner highlight bead.
        ctx.beginPath();
        ctx.arc(cx, cy - cell * 0.1, cell * 0.06, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(lighten(base, 0.5), 0.7);
        ctx.fill();
      }
    }
  },
};
