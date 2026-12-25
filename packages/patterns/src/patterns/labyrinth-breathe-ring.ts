import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.2,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.5,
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
 * labyrinth-breathe-ring — a concentric classical-labyrinth of nested rings
 * (each ring broken by a turn-gap so the path spirals inward) through which a
 * radial brightness wave pulses outward from the center, like a heartbeat
 * travelling the labyrinth's single winding path.
 *
 * Motion: the radial pulse front moves outward an integer number of full passes
 * over the 4s loop, wrapping back to the center at t=4s (seamless). rand only
 * places each ring's gap angle; the pulse is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — resting rings and the bright pulse crest use two fgColors
export const labyrinthBreatheRing: PatternGenerator = {
  name: 'labyrinth-breathe-ring',
  displayName: 'Labyrinth Breathe Ring',
  description: 'Concentric labyrinth rings with a radial brightness wave pulsing outward from the center like a travelling heartbeat',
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

    const { width, height, rand } = options;
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const crestColor = palette[palette.length > 1 ? 1 : 0];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    // Granularity scales ring count: higher granularity → more, tighter rings.
    const rings = Math.max(3, Math.round(9 * granularity)) + 4;
    const step = maxR / rings;
    const lw = step * ringWidth;

    // Radial pulse front advances outward integer passes per loop (seamless).
    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const front = (phase / (2 * Math.PI)) % 1;

    ctx.lineCap = 'round';

    for (let i = 1; i <= rings; i++) {
      const r = i * step;
      // Each ring breaks at a structural gap (rand only).
      const gapAngle = rand() * Math.PI * 2;
      const gapSpan = 0.5;
      // Brightness from a smooth wave keyed to ring radius vs the moving front.
      const ringPos = i / rings;
      let d = ringPos - front;
      d = ((d % 1) + 1) % 1; // distance ahead of the front, wrapped
      const glow = Math.pow(1 - d, 6); // sharp crest just at the front
      ctx.strokeStyle = lerpColor(restColor, crestColor, glow);
      ctx.lineWidth = lw * (0.7 + 0.6 * glow);
      ctx.beginPath();
      ctx.arc(cx, cy, r, gapAngle + gapSpan, gapAngle - gapSpan + Math.PI * 2);
      ctx.stroke();
    }
  },
};
