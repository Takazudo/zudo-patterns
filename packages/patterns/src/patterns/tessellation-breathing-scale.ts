import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 10,
    max: 55,
    step: 5,
    defaultValue: 35,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * tessellation-breathing-scale — an alternating up/down triangle tiling whose
 * triangles shrink toward and swell back from their own centroids in a smooth
 * radial "breathing" wave seeded from the canvas center outward.
 *
 * Motion: each triangle's scale is 1 minus a cosine of (loopPhase − distance to
 * center), so a contraction ring ripples outward and back. Centroids stay put;
 * only the per-tile scale animates — distinct from rotation or hue cycling.
 */
// scheme-mode: indexed — up/down triangles take alternating fgColors
export const tessellationBreathingScale: PatternGenerator = {
  name: 'tessellation-breathing-scale',
  displayName: 'Tessellation Breathing Scale',
  description: 'A triangular tiling whose triangles breathe in and out from their centroids in a radial wave rippling from the canvas center',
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
    const breathDepth = getParam(options, paramDefs, 'breathDepth') / 100;
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales triangle edge length.
    const side = Math.max(12, Math.round(34 * granularity));
    const h = (side * Math.sqrt(3)) / 2;
    const cols = Math.ceil(width / (side / 2)) + 4;
    const rows = Math.ceil(height / h) + 4;

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxDist = Math.hypot(width, height) / 2 + 1;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      const y = row * h;
      for (let col = -2; col < cols; col++) {
        const up = (col + row) % 2 === 0;
        const x = (col * side) / 2;
        // Centroid of this triangle.
        const tcx = x + side / 2;
        const tcy = up ? y + h * (2 / 3) : y + h * (1 / 3);
        const dist = Math.hypot(tcx - cx0, tcy - cy0) / maxDist;
        const breath = 1 - breathDepth * 0.5 * (1 - Math.cos(phase - dist * Math.PI * 2));
        ctx.fillStyle = palette[idx++ % palette.length];

        const pts: Array<[number, number]> = up
          ? [
              [x, y + h],
              [x + side, y + h],
              [x + side / 2, y],
            ]
          : [
              [x, y],
              [x + side, y],
              [x + side / 2, y + h],
            ];
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const px = tcx + (pts[i][0] - tcx) * breath;
          const py = tcy + (pts[i][1] - tcy) * breath;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
