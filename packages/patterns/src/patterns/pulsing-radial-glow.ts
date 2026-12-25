import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reach',
    label: 'Glow Reach',
    min: 0.4,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * pulsing-radial-glow — a single soft glow at the canvas center swells and
 * recedes rhythmically, brightening the field outward then settling back.
 *
 * Motion: the glow radius and intensity follow sin(phase) over an integer number
 * of pulses per 4s loop, so the still-frame at t=0 is reproduced at t=4s.
 */
// scheme-mode: semantic — bright fg core pulsing over a dark bg field
export const pulsingRadialGlow: PatternGenerator = {
  name: 'pulsing-radial-glow',
  displayName: 'Pulsing Radial Glow',
  description: 'A soft central glow that rhythmically swells and recedes, brightening the field outward then settling back',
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
    const reach = getParam(options, paramDefs, 'reach');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const glow = fgColors[0] ?? bg;
    const accent = fgColors[1] ?? glow;
    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    // cos: t=0 is the peak (a valid still-frame) and the pulse loops cleanly.
    // cos differs across the half-loop (cos(0)=1, cos(π)=−1), unlike sin.
    const pulse = 0.5 + 0.5 * Math.cos(phase);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);
    // Granularity scales how many concentric steps approximate the glow falloff.
    const steps = Math.max(24, Math.floor(64 * granularity));
    const radius = maxR * reach * (0.65 + 0.35 * pulse);
    const coreColor = lerpColor(glow, accent, pulse * 0.5);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Outer-to-inner so the bright core lands last.
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const r = radius * t;
      // Smoothstep falloff scaled by the pulse intensity.
      const fall = 1 - t;
      const k = fall * fall * (0.4 + 0.6 * pulse);
      ctx.fillStyle = lerpColor(bg, coreColor, k);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
