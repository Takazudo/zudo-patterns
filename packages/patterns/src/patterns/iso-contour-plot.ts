import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'levels', label: 'Contour Levels', min: 4, max: 24, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'octaves', label: 'Field Octaves', min: 1, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.25 },
  granularityParam(),
];

/**
 * Iso Contour Plot — topographic-style iso lines of an fBm scalar field.
 *
 * Samples a smooth noise field on a fine grid and draws marching-squares-style
 * contour segments where the field crosses each level threshold.
 */
// scheme-mode: semantic — bg + contour lines from fg pool
export const isoContourPlot: PatternGenerator = {
  name: 'iso-contour-plot',
  displayName: 'Iso Contour Plot',
  description: 'Topographic iso lines traced across a smooth scalar field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const levels = getParam(options, paramDefs, 'levels');
    const octaves = getParam(options, paramDefs, 'octaves');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseScale = 0.006;
    const scale = baseScale * granularity;
    const gcx = width / 2;
    const gcy = height / 2;

    const step = Math.max(3, Math.round(Math.min(width, height) / 80));
    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;

    const field = (gx: number, gy: number): number => {
      const x = (gx * step - gcx) * scale + gcx * baseScale;
      const y = (gy * step - gcy) * scale + gcy * baseScale;
      return fbm(noise, x, y, octaves) * 0.5 + 0.5;
    };

    // precompute sampled field
    const grid: number[][] = [];
    for (let gy = -2; gy < rows; gy++) {
      const rowArr: number[] = [];
      for (let gx = -2; gx < cols; gx++) {
        rowArr.push(field(gx, gy));
      }
      grid.push(rowArr);
    }
    const at = (gx: number, gy: number) => grid[gy + 2][gx + 2];

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let li = 0; li < levels; li++) {
      const t = (li + 0.5) / levels;
      const color = fgColors[li % fgColors.length];
      ctx.strokeStyle = withAlpha(color, 0.85);
      ctx.beginPath();
      for (let gy = -2; gy < rows - 1; gy++) {
        for (let gx = -2; gx < cols - 1; gx++) {
          const a = at(gx, gy);
          const b = at(gx + 1, gy);
          const c = at(gx + 1, gy + 1);
          const d = at(gx, gy + 1);
          const x0 = gx * step;
          const y0 = gy * step;
          // edge crossings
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
