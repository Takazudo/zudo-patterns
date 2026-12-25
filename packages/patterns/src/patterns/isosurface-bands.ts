import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bands', label: 'Isosurface Bands', min: 3, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'octaves', label: 'Field Octaves', min: 1, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'bandAlpha', label: 'Band Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam(),
];

/**
 * Isosurface Bands — filled scalar-field bands shaded like a cross-section of an
 * isosurface stack.
 *
 * Samples an fBm field on a fine grid and fills each cell with the palette color
 * for the band the field value falls into, producing layered banded "elevation"
 * regions reminiscent of a 3D isosurface sliced flat.
 */
// scheme-mode: indexed — bg + banded fg fills mapped from field bucket
export const isosurfaceBands: PatternGenerator = {
  name: 'isosurface-bands',
  displayName: 'Isosurface Bands',
  description: 'Layered scalar-field bands filled like a sliced isosurface stack',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bands = getParam(options, paramDefs, 'bands');
    const octaves = getParam(options, paramDefs, 'octaves');
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    // color rotation offset — unconditional draw for PRNG stability
    const colorOffset = Math.floor(rand() * fgColors.length);

    const baseScale = 0.006;
    const scale = baseScale * granularity;
    const gcx = width / 2;
    const gcy = height / 2;

    const step = Math.max(2, Math.round(Math.min(width, height) / 90));
    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;

    const field = (gx: number, gy: number): number => {
      const x = (gx * step - gcx) * scale + gcx * baseScale;
      const y = (gy * step - gcy) * scale + gcy * baseScale;
      return fbm(noise, x, y, octaves) * 0.5 + 0.5;
    };

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const x0 = gx * step;
        const y0 = gy * step;
        if (x0 > width || y0 > height || x0 + step < 0 || y0 + step < 0) continue;
        const v = field(gx, gy);
        const band = Math.min(bands - 1, Math.floor(v * bands));
        const color = fgColors[(band + colorOffset) % fgColors.length];
        ctx.fillStyle = withAlpha(color, bandAlpha);
        ctx.fillRect(x0, y0, step + 1, step + 1);
      }
    }

    // crisp contour strokes between bands for the isosurface-slice look
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    for (let li = 1; li < bands; li++) {
      const t = li / bands;
      ctx.strokeStyle = withAlpha(fgColors[(li + colorOffset) % fgColors.length], Math.min(1, bandAlpha + 0.1));
      ctx.beginPath();
      for (let gy = -2; gy < rows - 1; gy++) {
        for (let gx = -2; gx < cols - 1; gx++) {
          const a = field(gx, gy);
          const b = field(gx + 1, gy);
          const c = field(gx + 1, gy + 1);
          const d = field(gx, gy + 1);
          const x0 = gx * step;
          const y0 = gy * step;
          const pts: [number, number][] = [];
          if ((a < t) !== (b < t)) pts.push([x0 + (step * (t - a)) / (b - a), y0]);
          if ((b < t) !== (c < t)) pts.push([x0 + step, y0 + (step * (t - b)) / (c - b)]);
          if ((c < t) !== (d < t)) pts.push([x0 + step - (step * (t - c)) / (d - c), y0 + step]);
          if ((d < t) !== (a < t)) pts.push([x0, y0 + step - (step * (t - d)) / (a - d)]);
          if (pts.length >= 2) {
            ctx.moveTo(pts[0][0], pts[0][1]);
            ctx.lineTo(pts[1][0], pts[1][1]);
          }
        }
      }
      ctx.stroke();
    }
  },
};
