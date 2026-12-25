import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'heartSize',
    label: 'Heart Size',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Trace a crisp heart centred at (cx, cy), sized so it fits within ±size.
 * Two top lobes via bezier curves meeting at a bottom point — the classic
 * silhouette, proportioned to read cleanly at small tile sizes.
 */
function heartPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  const topY = cy - size * 0.35;
  const tipY = cy + size * 0.85;
  ctx.beginPath();
  // start at the bottom tip
  ctx.moveTo(cx, tipY);
  // left side up to the left lobe
  ctx.bezierCurveTo(
    cx - size, cy + size * 0.25,
    cx - size, topY - size * 0.55,
    cx - size * 0.5, topY - size * 0.55,
  );
  // left lobe crest to the centre dip
  ctx.bezierCurveTo(
    cx - size * 0.2, topY - size * 0.55,
    cx, topY - size * 0.15,
    cx, topY + size * 0.1,
  );
  // centre dip to the right lobe crest
  ctx.bezierCurveTo(
    cx, topY - size * 0.15,
    cx + size * 0.2, topY - size * 0.55,
    cx + size * 0.5, topY - size * 0.55,
  );
  // right lobe down to the bottom tip
  ctx.bezierCurveTo(
    cx + size, topY - size * 0.55,
    cx + size, cy + size * 0.25,
    cx, tipY,
  );
  ctx.closePath();
}

// scheme-mode: semantic — bg + heart fills from fg pool
export const heartsGrid: PatternGenerator = {
  name: 'hearts-grid',
  displayName: 'Hearts Grid',
  description: 'Repeating grid of clean heart motifs, offset row by row',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const heartSizeRatio = getParam(options, paramDefs, 'heartSize');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 6) * granularity;
    const size = cell * heartSizeRatio;

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // Per-row brick offset (cell/2) is added on top of the centered base origin.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      // half-cell brick offset on odd rows for a denser, friendlier pack
      const offset = r % 2 === 0 ? 0 : cell / 2;
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + offset + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -size * 2 || cx > width + size * 2 || cy < -size * 2 || cy > height + size * 2) continue;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        heartPath(ctx, cx, cy, size);
        ctx.fill();
      }
    }
  },
};
