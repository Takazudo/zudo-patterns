import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'angle',
    label: 'Seam Angle',
    min: -60,
    max: 60,
    step: 5,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'feather',
    label: 'Seam Feather',
    min: 0.01,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * drifting-duotone — the canvas is split into two flat foreground colors by a
 * soft diagonal seam that glides back and forth across the field, sweeping one
 * color over the other and back.
 *
 * Motion: the seam position is driven by cos(phase) over one 4s loop, so it
 * drifts to one side and smoothly returns, landing exactly on t=0 at t=4s.
 */
// scheme-mode: indexed — two fg colors divided by a drifting soft seam
export const driftingDuotone: PatternGenerator = {
  name: 'drifting-duotone',
  displayName: 'Drifting Duotone',
  description: 'Two flat palette colors divided by a soft diagonal seam that slides steadily across the canvas and wraps',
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
    const angleDeg = getParam(options, paramDefs, 'angle');
    const feather = getParam(options, paramDefs, 'feather');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorA = palette[0];
    const colorB = palette[Math.min(1, palette.length - 1)];

    const angle = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);

    // Projection extent along the seam-normal axis.
    const corners = [[0, 0], [width, 0], [0, height], [width, height]];
    let minP = Infinity;
    let maxP = -Infinity;
    for (const [px, py] of corners) {
      const p = px * dx + py * dy;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
    const span = maxP - minP || 1;

    const phase = loopPhase(options.timeSec, 4, 1);
    // Granularity scales the cell resolution of the painted gradient.
    const cells = Math.max(32, Math.floor(96 * granularity));
    const cw = width / cells + 1;
    const ch = height / cells + 1;
    const edge = Math.max(0.005, feather);

    // Seam oscillates around canvas center via cos(phase): seamless by
    // construction (cos(0) === cos(2π)). At t=0 the seam sits past center
    // (in-frame, non-trivial still frame); it drifts left and returns.
    const seam = 0.5 + 0.35 * Math.cos(phase);

    for (let r = 0; r <= cells; r++) {
      const y = (r / cells) * height;
      for (let c = 0; c <= cells; c++) {
        const x = (c / cells) * width;
        const u = (x * dx + y * dy - minP) / span;
        // Soft transition centered on the drifting seam position.
        const t = Math.min(1, Math.max(0, (u - seam) / edge + 0.5));
        ctx.fillStyle = lerpColor(colorA, colorB, t);
        ctx.fillRect(x, y, cw, ch);
      }
    }
  },
};
