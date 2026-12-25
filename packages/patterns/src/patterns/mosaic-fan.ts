import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'fanSize',
    label: 'Fan Size',
    type: 'slider',
    min: 26,
    max: 110,
    step: 1,
    defaultValue: 54,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales fan size.
  granularityParam(),
  {
    key: 'arcCount',
    label: 'Arc Count',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'gap',
    label: 'Arc Gap',
    type: 'slider',
    min: 0,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
    advanced: true,
  },
];

/**
 * Mosaic Fan — cobblestone-fan / opus arcuatum: overlapping fan-shaped arc bands
 * laid in offset rows. Each fan is a stack of concentric annular arc segments
 * radiating from a base point, like a fanned cobblestone or fish-scale paving.
 */
// scheme-mode: semantic — bg grout + fan arc colors from fg pool
export const mosaicFan: PatternGenerator = {
  name: 'mosaic-fan',
  displayName: 'Mosaic Fan',
  description: 'Fan-shaped cobblestone arcs laid in offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const fanSize = getParam(options, paramDefs, 'fanSize');
    const arcCount = Math.max(2, Math.round(getParam(options, paramDefs, 'arcCount')));
    const gap = getParam(options, paramDefs, 'gap');

    // Guard against a fully-blank render: granularity now seed-randomizes (pgen#3474),
    // so a small drawn value can shrink the fan until arcThick = radius/arcCount −
    // gap drops below the 0.5 px draw threshold on line ~90, skipping every fan.
    // Floor the radius so at least one arc ring is always thick enough to draw.
    const minRadiusForArcs = (0.5 + gap) * arcCount + 0.5;
    const radius = Math.max(fanSize * granularity, minRadiusForArcs);
    ctx.fillStyle = darken(bg, 0.35);
    ctx.fillRect(0, 0, width, height);

    // Fans are spaced one radius apart horizontally, half-radius vertically,
    // with alternating-row horizontal offset for the fan tessellation.
    const stepX = radius;
    const stepY = radius * 0.62;
    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;
    const arcThick = (radius / arcCount) - gap;
    // Center each axis independently using its own pitch.
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    for (let row = -2; row < rows; row++) {
      const offset = (row & 1) ? stepX / 2 : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * stepX + offset + ox;
        const cy = row * stepY + oy;

        // Consume rand unconditionally for color rotation per fan.
        const rot = Math.floor(rand() * fgColors.length);

        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;
        if (arcThick < 0.5) continue;

        // Draw arcs back-to-front (outer to inner) so inner rings sit on top.
        for (let a = arcCount - 1; a >= 0; a--) {
          const rOuter = (a + 1) * (radius / arcCount);
          const rInner = rOuter - arcThick;
          if (rInner < 0) continue;
          const base = fgColors[(rot + a) % fgColors.length];

          ctx.beginPath();
          ctx.arc(cx, cy, rOuter, Math.PI, Math.PI * 2, false);
          ctx.arc(cx, cy, Math.max(0, rInner), Math.PI * 2, Math.PI, true);
          ctx.closePath();

          const grad = ctx.createLinearGradient(cx, cy - rOuter, cx, cy);
          grad.addColorStop(0, lighten(base, 0.2));
          grad.addColorStop(1, darken(base, 0.15));
          ctx.fillStyle = grad;
          ctx.fill();

          ctx.strokeStyle = withAlpha(darken(base, 0.4), 0.35);
          ctx.lineWidth = 0.5;
          ctx.stroke();
        }
      }
    }
  },
};
