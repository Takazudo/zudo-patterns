import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Recursion Depth',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'cycleCount',
    label: 'Color Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sierpinski-depth-color-cycle — the Sierpinski triangle gasket, with a band of
 * color sweeping inward from depth to depth so the recursion levels light up in
 * turn like ripples running down the self-similar structure.
 *
 * Motion: a hue-position offset travels through the depth axis (integer laps over
 * the 4s loop). Each sub-triangle's fill is a palette blend keyed on its depth
 * minus the travelling offset, so the lit band marches and re-enters seamlessly.
 */
// scheme-mode: indexed — sub-triangle color is a depth-keyed palette blend
export const sierpinskiDepthColorCycle: PatternGenerator = {
  name: 'sierpinski-depth-color-cycle',
  displayName: 'Sierpinski Depth Color Cycle',
  description: 'The Sierpinski gasket with a band of color sweeping inward from one recursion level to the next like ripples down the structure',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const cycleCount = Math.round(getParam(options, paramDefs, 'cycleCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, cycleCount);
    const travel = phase / (2 * Math.PI);

    // Granularity scales the gasket size (≥1 dimension honoured).
    const size = Math.min(width, height) * 0.94 * granularity;
    const cx = width / 2;
    const cy = height / 2 + size * 0.28;
    const h = (Math.sqrt(3) / 2) * size;
    const a: [number, number] = [cx, cy - h];
    const b: [number, number] = [cx - size / 2, cy];
    const c: [number, number] = [cx + size / 2, cy];

    const mid = (p: [number, number], q: [number, number]): [number, number] => [
      (p[0] + q[0]) / 2,
      (p[1] + q[1]) / 2,
    ];

    const fillTri = (
      p: [number, number],
      q: [number, number],
      r: [number, number],
      d: number,
    ): void => {
      if (d === 0) {
        // Travelling color band keyed on the sub-triangle's vertical position,
        // so the lit band marches down the gasket as `travel` advances.
        const yNorm = ((p[1] + q[1] + r[1]) / 3 - (cy - h)) / h;
        const u = ((travel + yNorm) % 1 + 1) % 1;
        const idx = Math.floor(u * palette.length);
        const frac = u * palette.length - idx;
        ctx.fillStyle = lerpColor(
          palette[idx % palette.length],
          palette[(idx + 1) % palette.length],
          frac,
        );
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(q[0], q[1]);
        ctx.lineTo(r[0], r[1]);
        ctx.closePath();
        ctx.fill();
        return;
      }
      fillTri(p, mid(p, q), mid(p, r), d - 1);
      fillTri(mid(p, q), q, mid(q, r), d - 1);
      fillTri(mid(p, r), mid(q, r), r, d - 1);
    };

    fillTri(a, b, c, depth);
  },
};
