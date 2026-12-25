import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 4,
    max: 48,
    step: 1,
    defaultValue: 16,
  },
  {
    // hardcoded-const: ring line width (was literal 1)
    type: 'slider',
    key: 'ringLineWidth',
    label: 'Ring Line Width',
    min: 0.25,
    max: 3,
    step: 0.25,
    defaultValue: 1,
    advanced: true,
  },
  {
    // hardcoded-const: spoke line width (was literal 0.75)
    type: 'slider',
    key: 'spokeLineWidth',
    label: 'Spoke Line Width',
    min: 0.25,
    max: 3,
    step: 0.25,
    defaultValue: 0.75,
    advanced: true,
  },
];

/**
 * Polar grid — concentric rings crossed by radial spokes, like polar graph paper.
 * Rings are evenly spaced outward from a center point; spokes fan out at equal angles.
 * Granularity drives the ring count (and thus ring spacing).
 */
// scheme-mode: semantic
export const polarGrid: PatternGenerator = {
  name: 'polar-grid',
  displayName: 'Polar Grid',
  description: 'Concentric rings crossed by evenly spaced radial spokes, like polar graph paper',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = Math.max(2, Math.round(getParam(options, paramDefs, 'spokes')));
    const ringLineWidth = getParam(options, paramDefs, 'ringLineWidth');
    const spokeLineWidth = getParam(options, paramDefs, 'spokeLineWidth');

    // Center the polar field; spokes/rings radiate symmetrically so the granularity
    // root point is the center by construction (already-symmetric, no recentering needed).
    const cx = width / 2;
    const cy = height / 2;

    // Max radius reaches the farthest corner so the grid fills the canvas.
    const maxR = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));

    // Granularity scales ring count: higher granularity → more rings (denser, tighter spacing).
    const baseRings = 8;
    const rings = Math.max(2, Math.round(baseRings * granularity));
    // Guard min ring spacing so small canvases still show distinct rings.
    const ringStep = Math.max(2, maxR / rings);

    const ringColor = fgColors[0];
    const spokeColor = fgColors[1] ?? fgColors[0];

    ctx.setLineDash([]);

    // Spokes — radial lines from center to the outer radius.
    ctx.strokeStyle = spokeColor;
    ctx.lineWidth = spokeLineWidth;
    for (let s = 0; s < spokes; s++) {
      const angle = (s / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
      ctx.stroke();
    }

    // Concentric rings outward from the center, extending past maxR so corners are covered.
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = ringLineWidth;
    const ringCount = Math.ceil(maxR / ringStep) + 4;
    for (let i = 1; i <= ringCount; i++) {
      const r = i * ringStep;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
