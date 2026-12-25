import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'haloRadius',
    label: 'Halo Radius',
    min: 0.25,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Halo Thickness',
    min: 0.1,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * breathing-halo — a soft luminous ring centered on the canvas that expands and
 * contracts while its glow swells, like a slow halo of light pulsing out of a
 * dim field. Unlike a filled glow, the brightness peaks at a ring radius, not
 * the center.
 *
 * Motion: the ring radius and brightness are both driven by cos(phase) over one
 * cycle per 4s loop, so the widest/brightest t=0 frame equals t=4s.
 */
// scheme-mode: semantic — one fg luminous ring breathing over a dim bg
export const breathingHalo: PatternGenerator = {
  name: 'breathing-halo',
  displayName: 'Breathing Halo',
  description: 'A soft luminous ring expands and contracts while its glow swells, pulsing out of a dim field',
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
    const haloRadius = getParam(options, paramDefs, 'haloRadius');
    const thickness = getParam(options, paramDefs, 'thickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const halo = fgColors[0] ?? bg;
    const phase = loopPhase(options.timeSec, 4, 1);
    const breath = Math.cos(phase);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);
    // Ring radius breathes; brightness peaks when widest (cos=1 at t=0).
    const ringR = maxR * haloRadius * (1 + 0.35 * breath);
    const halfBand = maxR * thickness;
    const inner = Math.max(0, ringR - halfBand);
    const outer = ringR + halfBand;
    const peak = 0.55 + 0.45 * (0.5 + 0.5 * breath);

    // Granularity scales the gradient stop count for a smoother band.
    const innerStop = Math.max(0.01, Math.min(0.98, inner / outer));
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, outer);
    grad.addColorStop(0, withAlpha(halo, 0));
    grad.addColorStop(innerStop, withAlpha(halo, 0));
    grad.addColorStop(Math.min(0.99, (innerStop + 1) / 2), withAlpha(halo, peak));
    grad.addColorStop(1, withAlpha(halo, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // A faint extra inner glow that intensifies with granularity for depth.
    if (granularity > 1) {
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, inner);
      core.addColorStop(0, withAlpha(halo, 0.08 * Math.min(2, granularity)));
      core.addColorStop(1, withAlpha(halo, 0));
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, width, height);
    }
  },
};
