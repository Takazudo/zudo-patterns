import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Wave Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of concentric seigaiha arcs nested in each wave.
    key: 'arcRings',
    label: 'Arc Rings',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    // How strongly a horizontal tide hue-shift sweeps across columns (band width).
    key: 'tideBandWidth',
    label: 'Tide Band Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
];

const BASE_RADIUS = 26;

/**
 * Seigaiha Tide Bands — the traditional Japanese overlapping-wave (seigaiha)
 * scale grid, but the leading colour advances in horizontal "tide" bands so
 * the surface reads as broad colour swells crossing the wave field.
 */
// scheme-mode: semantic — bg from palette[0]; nested arcs from fg pool
export const seigaihaTideBands: PatternGenerator = {
  name: 'seigaiha-tide-bands',
  displayName: 'Seigaiha Tide Bands',
  description: 'Overlapping seigaiha waves grouped into horizontal tide colour bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = Math.max(6, BASE_RADIUS * granularity);
    const arcRings = Math.max(2, Math.round(getParam(options, paramDefs, 'arcRings')));
    const tideBandWidth = Math.max(1, Math.round(getParam(options, paramDefs, 'tideBandWidth')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const colStep = radius;
    const rowStep = radius * 0.5;

    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    const ringStep = radius / arcRings;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      const xShift = (row & 1) ? radius * 0.5 : 0;
      const tideBand = Math.floor((row + cols) / tideBandWidth);
      // Keep the PRNG advancing once per row regardless of branches.
      rand();

      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox + xShift;
        if (cx + radius < 0 || cx - radius > width) continue;

        // Draw nested arcs outer→inner so inner rings sit on top (painter's order).
        for (let r = arcRings - 1; r >= 0; r--) {
          const rr = radius - r * ringStep;
          const color = fgColors[wrapIndex(tideBand + r + colorOffset, fgColors.length)];
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cx, cy, rr, Math.PI, 2 * Math.PI);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
