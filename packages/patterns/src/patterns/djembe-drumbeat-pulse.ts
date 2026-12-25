import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'beatRate',
    label: 'Beats Per Loop',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * djembe-drumbeat-pulse — concentric drum-skin rings that fire outward in
 * sharp percussive bursts: a ring snaps bright and expands on each beat then
 * fades, so the field throbs like a struck djembe head.
 *
 * Motion: a sawtooth beat clock driving ring radius and opacity. The clock
 * completes an ODD number of beats (3/5/7) per loop, so the half-loop frame is
 * always the off-beat — t=0 ≠ t=2 — while t=0 still matches t=4s (seamless).
 * Each ring's intensity is a function of `frac(beatPhase − ringId)`.
 */
// scheme-mode: indexed — each drum ring takes the next fgColor
export const djembeDrumbeatPulse: PatternGenerator = {
  name: 'djembe-drumbeat-pulse',
  displayName: 'Djembe Drumbeat Pulse',
  description: 'Concentric drum-skin rings that fire outward in sharp percussive bursts, snapping bright and expanding on each beat then fading, so the field throbs like a struck djembe head',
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
    const beatRate = Math.round(getParam(options, paramDefs, 'beatRate'));
    const granularity = getParam(options, paramDefs, 'granularity');
    // Odd beat count (3/5/7) so the half-loop frame is the off-beat (t=0 ≠ t=2).
    const beats = beatRate * 2 + 1;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) * 0.5;
    // Granularity sets the number of concentric drum rings.
    const rings = Math.max(4, Math.floor(8 * granularity));

    // Beat clock advances `beats` whole steps over the loop → seamless.
    const beatPhase = (loopPhase(options.timeSec, 4, beats) / (2 * Math.PI)) % 1;

    for (let i = 0; i < rings + 4; i++) {
      if (i >= rings) break;
      // Sawtooth strike envelope per ring, offset so the beat travels outward.
      const f = ((beatPhase - i / rings) % 1 + 1) % 1;
      // Sharp attack, slow decay — percussive envelope.
      const env = Math.pow(1 - f, 3);
      const baseR = (i / rings) * maxR;
      const r = baseR + env * (maxR / rings) * 1.6;
      const lineW = Math.max(1, (maxR / rings) * (0.25 + 0.9 * env));
      ctx.strokeStyle = palette[i % palette.length];
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Center strike dot pulses on the down-beat.
    const hit = Math.pow(1 - beatPhase, 3);
    ctx.fillStyle = palette[0];
    ctx.beginPath();
    ctx.arc(cx, cy, (maxR / rings) * (0.4 + 1.2 * hit), 0, Math.PI * 2);
    ctx.fill();
  },
};
