import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Confetti Count',
    min: 30,
    max: 220,
    step: 10,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 2,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'fallCycles',
    label: 'Fall Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * confetti-drift — a loose cloud of round confetti dots that drift steadily
 * DOWNWARD while gently swaying side to side, wrapping back to the top when they
 * fall off the bottom so the fall never ends. Each dot has a structural random
 * column, size jitter, color and sway phase, but its vertical travel is purely
 * time-driven.
 *
 * Motion: vertical position = (baseY + fallCycles·loopFraction·height) wrapped
 * by canvas height; horizontal sway = sin over the same loop. Integer fall
 * cycles per 4s loop means the cloud at t=4s overlays t=0 (seamless). Distinct
 * from the static `confetti` scatter — these pieces actually rain down.
 */
// scheme-mode: indexed — each piece keeps a fixed fgColor while it drifts
export const confettiDrift: PatternGenerator = {
  name: 'confetti-drift',
  displayName: 'Confetti Drift',
  description: 'A cloud of round confetti dots that drifts steadily downward while swaying sideways, wrapping from bottom back to top so the fall loops forever',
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
    const rand = options.rand;
    const granularity = getParam(options, paramDefs, 'granularity');
    // Granularity scales piece count (density): higher granularity = more, finer confetti.
    const count = Math.max(8, Math.round(getParam(options, paramDefs, 'count') * granularity));
    const baseRadius = getParam(options, paramDefs, 'dotRadius');
    const fallCycles = Math.round(getParam(options, paramDefs, 'fallCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Normalised loop fraction [0,1): vertical travel is fallCycles screens.
    const frac = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const swayPhaseBase = loopPhase(options.timeSec, 4, fallCycles);

    // rand is STRUCTURAL only — a fixed-count loop seeds each piece's column,
    // start height, size, color, and sway parameters. timeSec-independent count.
    for (let i = 0; i < count; i++) {
      const baseX = rand() * width;
      const baseY = rand() * height;
      const sizeJitter = 0.6 + rand() * 0.8;
      const colorIdx = Math.floor(rand() * palette.length);
      const swayPhase = rand() * Math.PI * 2;
      const swayAmp = baseRadius * (1.5 + rand() * 2.5);

      const travel = frac * fallCycles * height;
      const y = ((baseY + travel) % height + height) % height;
      const sway = Math.sin(swayPhaseBase + swayPhase) * swayAmp;
      const x = ((baseX + sway) % width + width) % width;

      ctx.fillStyle = palette[colorIdx];
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1, baseRadius * sizeJitter), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
