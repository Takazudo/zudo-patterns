import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of distinct fg colors cycled across the scale tessellation.
    key: 'colorCount',
    label: 'Color Variety',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    // Triangle aspect: height relative to base width (taller = more pointed).
    key: 'aspect',
    label: 'Scale Aspect',
    type: 'slider',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Uroko (scales) — a tessellation of triangles, alternating up/down rows, that
 * read as overlapping fish or dragon scales. Adjacent triangles alternate
 * between palette colors to make the diamond-of-two-triangles scale unit pop.
 * Filled triangles.
 */
// scheme-mode: semantic — bg fill + alternating triangle scales from fg pool
export const urokoScales: PatternGenerator = {
  name: 'uroko-scales',
  displayName: 'Uroko Scales',
  description: 'Tessellated triangles forming alternating-color fish/dragon scales',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colorCount = Math.max(1, Math.round(getParam(options, paramDefs, 'colorCount')));
    const aspect = getParam(options, paramDefs, 'aspect');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const triW = (Math.max(width, height) / 12) / granularity;
    const triH = triW * aspect;

    const cols = Math.ceil(width / triW) + 4;
    const rows = Math.ceil(height / triH) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // triW and triH differ, so compute each axis offset independently.
    const { ox } = centeredGridOrigin(width, height, triW);
    const { oy } = centeredGridOrigin(width, height, triH);

    const pal = fgColors.slice(0, Math.min(colorCount, fgColors.length));

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      const y0 = row * triH + oy;
      const y1 = y0 + triH;
      for (let col = -2; col < cols; col++) {
        const x = col * triW + ox;
        const xMid = x + triW / 2;
        const xEnd = x + triW;

        // Skip fully offscreen.
        if (xEnd < 0 || x > width || y1 < 0 || y0 > height) {
          idx++;
          continue;
        }

        // Up-pointing triangle (apex at top center).
        ctx.fillStyle = pal[wrapIndex(idx + colorOffset, pal.length)];
        ctx.beginPath();
        ctx.moveTo(xMid, y0);
        ctx.lineTo(xEnd, y1);
        ctx.lineTo(x, y1);
        ctx.closePath();
        ctx.fill();

        // Down-pointing complementary triangle, offset half a cell, filling
        // the inverted gaps with the alternating color.
        ctx.fillStyle = pal[wrapIndex(idx + 1 + colorOffset, pal.length)];
        ctx.beginPath();
        ctx.moveTo(x + triW / 2, y1);
        ctx.lineTo(xEnd + triW / 2, y0);
        ctx.lineTo(x + triW, y0);
        ctx.closePath();
        ctx.fill();

        idx++;
      }
    }
  },
};
