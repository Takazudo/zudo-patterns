import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // How many curve plots tile across the canvas (per axis baseline cell).
    key: 'cellDivisions',
    label: 'Plot Cells',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // Steepness of the sigmoid jump at the equivalence point.
    key: 'steepness',
    label: 'Curve Steepness',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Stroke weight of the plotted titration curve.
    key: 'curveWeight',
    label: 'Curve Weight',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
];

/**
 * Titration Curve Grid — a sheet of pH-vs-volume titration plots.
 *
 * Each grid cell carries faint chart gridlines, a monotonic sigmoid curve
 * (the classic acid-base titration shape) with a jittered equivalence-point
 * volume, and a marked equivalence node where the curve crosses its midpoint.
 */
// scheme-mode: semantic — bg chart paper + fgColors for gridlines, curves, equivalence nodes
export const titrationCurveGrid: PatternGenerator = {
  name: 'titration-curve-grid',
  displayName: 'Titration Curve Grid',
  description:
    'Grid of pH-vs-volume titration plots: monotonic sigmoid curves with faint chart gridlines and marked equivalence-point nodes, like a chemistry lab sheet',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'cellDivisions')));
    const steepness = getParam(options, paramDefs, 'steepness');
    const curveWeight = getParam(options, paramDefs, 'curveWeight');

    // Granularity drives plot size: higher granularity => more, smaller plots.
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const gridColor = fgColors[0];
    const samples = 40;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;

        // Skip plots entirely outside the canvas.
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        // Consume rand() unconditionally for stable PRNG sequencing.
        const eqPoint = 0.3 + rand() * 0.4; // equivalence-point volume fraction
        const curveColor = fgColors[1 + Math.floor(rand() * Math.max(1, fgColors.length - 1))];
        const nodeColor = fgColors[1 + Math.floor(rand() * Math.max(1, fgColors.length - 1))];

        const pad = cell * 0.12;
        const plotX = x0 + pad;
        const plotY = y0 + pad;
        const plotW = cell - pad * 2;
        const plotH = cell - pad * 2;

        // Faint internal chart gridlines (4×4) — the lab-sheet look.
        ctx.strokeStyle = withAlpha(gridColor, 0.12);
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        for (let g = 0; g <= 4; g++) {
          const gx = plotX + (plotW * g) / 4;
          const gy = plotY + (plotH * g) / 4;
          ctx.moveTo(gx, plotY);
          ctx.lineTo(gx, plotY + plotH);
          ctx.moveTo(plotX, gy);
          ctx.lineTo(plotX + plotW, gy);
        }
        ctx.stroke();

        // Sigmoid titration curve: pH rises slowly, jumps at the equivalence
        // point, then plateaus. y increases downward, so high pH sits near top.
        ctx.strokeStyle = curveColor;
        ctx.lineWidth = curveWeight;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let s = 0; s <= samples; s++) {
          const t = s / samples;
          const sig = 1 / (1 + Math.exp(-steepness * (t - eqPoint)));
          const px = plotX + t * plotW;
          const py = plotY + plotH - sig * plotH;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Equivalence-point node: where the curve crosses pH 0.5.
        const nodeX = plotX + eqPoint * plotW;
        const nodeY = plotY + plotH - 0.5 * plotH;
        const nodeR = Math.max(1.5, cell * 0.04);
        ctx.fillStyle = nodeColor;
        ctx.beginPath();
        ctx.arc(nodeX, nodeY, nodeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
