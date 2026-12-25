import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of nested concentric lozenge outlines per pine-bark unit.
    key: 'nestCount',
    label: 'Nest Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Matsukawabishi (pine-bark lozenge) — elongated diamonds, each rendered as a
 * stack of nested concentric lozenges, tiled in offset rows so the layered
 * pine-bark bands interlock. Stroke-only lozenges.
 */
// scheme-mode: semantic — bg fill + nested lozenge outlines cycled from fg pool
export const matsukawabishi: PatternGenerator = {
  name: 'matsukawabishi',
  displayName: 'Matsukawabishi',
  description: 'Stacked elongated diamonds nested inside one another, evoking the layered scales of pine bark in this traditional Japanese motif',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const nestCount = Math.max(2, Math.round(getParam(options, paramDefs, 'nestCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const halfW = (Math.max(width, height) / 8) / granularity;
    const halfH = halfW * 1.5; // elongated vertically
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, halfW * 0.04);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'miter';

    const stepX = halfW * 2;
    const stepY = halfH * 2;
    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // stepX and stepY differ, so compute each axis offset independently.
    // Per-row half-step offset is added on top of the centered base ox.
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    const lozenge = (cx: number, cy: number, hw: number, hh: number): void => {
      ctx.beginPath();
      ctx.moveTo(cx, cy - hh);
      ctx.lineTo(cx + hw, cy);
      ctx.lineTo(cx, cy + hh);
      ctx.lineTo(cx - hw, cy);
      ctx.closePath();
      ctx.stroke();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset alternate rows by half for the brick interlock.
        const cx = col * stepX + (row % 2 === 0 ? 0 : halfW) + ox;
        const cy = row * stepY + oy;

        if (cx + halfW < 0 || cx - halfW > width || cy + halfH < 0 || cy - halfH > height) {
          idx++;
          continue;
        }

        for (let k = 0; k < nestCount; k++) {
          const t = 1 - k / nestCount;
          ctx.strokeStyle = fgColors[wrapIndex(idx + k + colorOffset, fgColors.length)];
          lozenge(cx, cy, halfW * t, halfH * t);
        }
        idx++;
      }
    }
  },
};
