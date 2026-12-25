import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'grid',
    label: 'Knot Grid',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rotating-trefoil-knot — a grid of trefoil (three-lobed) knot medallions, each
 * drawn as a parametric over-under loop, slowly turning in place.
 *
 * Motion: every knot rotates about its own centre by an integer number of full
 * turns over the 4s loop, so the still-frame and end-frame coincide (seamless).
 */
// scheme-mode: indexed — each knot lobe is tinted from a rotating fgColors slot
export const rotatingTrefoilKnot: PatternGenerator = {
  name: 'rotating-trefoil-knot',
  displayName: 'Rotating Trefoil Knot',
  description: 'A grid of three-lobed trefoil knot medallions, each a parametric over-and-under loop turning slowly about its own centre',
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
    const grid = Math.round(getParam(options, paramDefs, 'grid'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cellW = width / grid;
    const cellH = height / grid;
    const radius = Math.min(cellW, cellH) * 0.38;
    // Granularity refines the number of sampled points along the knot curve.
    const samples = Math.max(60, Math.floor(120 * granularity));

    for (let gy = 0; gy < grid + 4; gy++) {
      if (gy >= grid) break;
      for (let gx = 0; gx < grid + 4; gx++) {
        if (gx >= grid) break;
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const rot = phase + (gx + gy) * 0.0; // uniform spin
        const color = palette[(gx + gy) % palette.length];
        const accent = palette[(gx + gy + 1) % palette.length];

        ctx.lineWidth = Math.max(2, radius * 0.22);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const t = (i / samples) * Math.PI * 2;
          // Parametric trefoil knot projected to 2D.
          const px = cx + radius * (Math.sin(t + rot) + 2 * Math.sin(2 * t + rot));
          const py = cy + radius * (Math.cos(t + rot) - 2 * Math.cos(2 * t + rot)) * 0.5;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = lerpColor(color, accent, 0.3);
        ctx.stroke();
      }
    }
  },
};
