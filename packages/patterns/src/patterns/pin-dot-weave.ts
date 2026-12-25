import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of pin-dot columns across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 20, max: 70, step: 1, defaultValue: 40 },
  // Pin radius in pixels — tiny dots like a pinhole weave.
  { type: 'slider', key: 'pinRadius', label: 'Pin Size', min: 0.6, max: 2.4, step: 0.1, defaultValue: 1.2 },
  // Granularity divides cell size: higher = finer, tighter pin weave.
  granularityParam({ label: 'Pin Density' }),
];

/**
 * Pin Dot Weave — a very fine square grid of minuscule single-color pin dots,
 * offset every other row to read as a woven mesh. The understated pin-dot
 * texture: subtle, fabric-like, dense.
 */
// scheme-mode: minimal-2 — bg base with a single fg pin-dot weave
export const pinDotWeave: PatternGenerator = {
  name: 'pin-dot-weave',
  displayName: 'Pin Dot Weave',
  description: 'Very fine offset grid of tiny single-color pin dots like a woven mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const pinRadius = getParam(options, paramDefs, 'pinRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Seeded pin color (consume rand() unconditionally).
    const pin = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = pin;

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < nRows; row++) {
      // Brick-offset every other row for the woven read.
      const xShift = row % 2 === 0 ? 0 : cell / 2;
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2 + xShift;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, pinRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
