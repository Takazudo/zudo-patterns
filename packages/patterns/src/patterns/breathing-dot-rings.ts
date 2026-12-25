import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringGap',
    label: 'Ring Gap',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 2,
    max: 9,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * breathing-dot-rings — dots laid out on concentric rings around the canvas
 * center, with each ring slowly expanding and contracting on a phase offset from
 * its neighbours so the whole target "breathes": rings push out and draw back in
 * a continuous in-and-out pulse, dot sizes swelling at the peak of each breath.
 *
 * Motion: each ring's radius = baseR + breatheAmp·sin(breathCycles·loopPhase −
 * ringIndex·k), a phase-lagged expansion that completes whole cycles over the 4s
 * loop (seamless). Distinct from ripple-wave-dots (a square grid sampled by a
 * wave) — here the DOTS THEMSELVES are arranged in rings and the rings move.
 */
// scheme-mode: indexed — each concentric ring takes its own fgColor
export const breathingDotRings: PatternGenerator = {
  name: 'breathing-dot-rings',
  displayName: 'Breathing Dot Rings',
  description: 'Dots arranged on concentric rings around the center where each ring expands and contracts on a phase-lagged pulse, so the whole target breathes in and out',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const ringGap = Math.max(5, getParam(options, paramDefs, 'ringGap') / granularity);
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + ringGap;
    const ringCount = Math.ceil(maxR / ringGap) + 4;

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const breatheAmp = ringGap * 0.45;
    const ringLag = 0.6;

    // Center dot.
    const centerBreath = 0.5 + 0.5 * Math.sin(phase);
    ctx.fillStyle = palette[0];
    ctx.beginPath();
    ctx.arc(cx, cy, dotRadius * (0.6 + 0.6 * centerBreath), 0, Math.PI * 2);
    ctx.fill();

    for (let ring = 1; ring < ringCount; ring++) {
      const ringPhase = phase - ring * ringLag;
      const breath = Math.sin(ringPhase);
      const radius = ring * ringGap + breath * breatheAmp;
      if (radius <= 0) continue;
      // Keep arc length between dots roughly constant as rings grow.
      const dotsOnRing = Math.max(6, Math.round((2 * Math.PI * radius) / (ringGap * 0.9)));
      const dotR = dotRadius * (0.7 + 0.5 * (0.5 + 0.5 * breath));
      ctx.fillStyle = palette[ring % palette.length];
      for (let s = 0; s < dotsOnRing; s++) {
        const a = (s / dotsOnRing) * Math.PI * 2;
        const px = cx + Math.cos(a) * radius;
        const py = cy + Math.sin(a) * radius;
        if (px < -dotR || px > width + dotR || py < -dotR || py > height + dotR) continue;
        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
