import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellPx', label: 'Cell Size (Granularity)', min: 3, max: 16, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'levels', label: 'Terrace Levels', min: 3, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'noiseScale', label: 'Contour Scale', min: 1, max: 6, step: 0.25, defaultValue: 3 },
  { type: 'slider', key: 'stepShade', label: 'Step Shading', min: 0.05, max: 0.4, step: 0.02, defaultValue: 0.16 },
  colorOffsetParam(),
];

/**
 * Terrace contour steps — a stepped-terrace relief of a noise heightfield.
 * Continuous fbm noise is quantized into discrete elevation bands; each band
 * gets a color from the fg pool plus a brightness ramp so the field reads as
 * stacked plateaus / rice terraces. A small drop-shadow offset on each band
 * boundary (drawn lower-band-first, i.e. back-to-front by elevation) gives the
 * stepped depth cue. Cell-grid iteration; offscreen cells skipped.
 */
// scheme-mode: indexed — elevation band -> fg color index
export const terraceContourSteps: PatternGenerator = {
  name: 'terrace-contour-steps',
  displayName: 'Terrace Contour Steps',
  description: 'Quantized noise heightfield as stepped contour terraces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const cellPx = getParam(options, paramDefs, 'cellPx');
    const levels = getParam(options, paramDefs, 'levels');
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const stepShade = getParam(options, paramDefs, 'stepShade');

    const cols = Math.ceil(width / cellPx) + 1;
    const rows = Math.ceil(height / cellPx) + 1;
    const inv = 1 / Math.max(width, height);

    // Compute quantized level per cell.
    const lvl: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const line: number[] = [];
      for (let c = 0; c < cols; c++) {
        const px = c * cellPx;
        const py = r * cellPx;
        const n = (fbm(noise, px * inv * noiseScale, py * inv * noiseScale, 4) + 1) / 2;
        line.push(Math.min(levels - 1, Math.floor(n * levels)));
      }
      lvl.push(line);
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = c * cellPx;
        const py = r * cellPx;
        if (px > width || py > height) continue;

        const level = lvl[r][c];
        const t = levels > 1 ? level / (levels - 1) : 0;
        const ci = level % rotatedFg.length;
        const base = rotatedFg[ci];
        const shade = (t - 0.5) * 2 * stepShade;
        ctx.fillStyle = shade >= 0 ? lighten(base, shade) : darken(base, -shade);
        ctx.fillRect(px, py, cellPx + 1, cellPx + 1);

        // Step riser shadow: where the cell to the right/below is a lower band,
        // draw a thin dark edge to fake the terrace drop (depth cue).
        if (c + 1 < cols && lvl[r][c + 1] < level) {
          ctx.fillStyle = darken(base, stepShade * 2);
          ctx.fillRect(px + cellPx, py, Math.max(1, cellPx * 0.25), cellPx + 1);
        }
        if (r + 1 < rows && lvl[r + 1][c] < level) {
          ctx.fillStyle = darken(base, stepShade * 2.5);
          ctx.fillRect(px, py + cellPx, cellPx + 1, Math.max(1, cellPx * 0.25));
        }
      }
    }
  },
};
