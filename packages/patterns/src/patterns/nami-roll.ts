import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveBands',
    label: 'Wave Bands',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'rollCycles',
    label: 'Roll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * nami-roll — stacked bands of nami (波) ocean swells that scroll horizontally,
 * each crest rolling across the canvas so the sea visibly moves as a continuous
 * current of sine-wave ribbons.
 *
 * Motion: loopPhase shifts the horizontal sample offset of every band by an
 * integer number of wavelengths over the 4s loop, giving a seamless roll; deeper
 * bands roll slightly slower for a parallax current.
 */
// scheme-mode: indexed — each wave band is filled from a different fgColor, depth-shaded
export const namiRoll: PatternGenerator = {
  name: 'nami-roll',
  displayName: 'Nami Roll',
  description: 'Stacked ribbons of ocean swells whose sine-wave crests scroll horizontally at parallax speeds, rolling the sea as a continuous current',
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
    const waveBands = Math.round(getParam(options, paramDefs, 'waveBands'));
    const rollCycles = Math.round(getParam(options, paramDefs, 'rollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, rollCycles);

    // Granularity scales horizontal sample resolution and wave frequency.
    const samples = Math.max(32, Math.floor(width * granularity));
    const freq = Math.max(1, Math.round(2 * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bandH = height / waveBands;
    // Draw back-to-front so nearer bands overlap farther ones.
    for (let b = waveBands - 1 + 4; b >= 0; b--) {
      const bandIndex = b % (waveBands + 4);
      const depth = bandIndex / (waveBands + 3);
      const baseY = bandIndex * bandH;
      const amp = bandH * (0.5 + depth * 0.4);
      // Parallax: nearer (lower) bands roll faster than far (upper) ones.
      const rollOffset = phase * (0.6 + depth * 0.8);

      const col = palette[bandIndex % palette.length];
      ctx.fillStyle = lerpColor(col, bg, depth * 0.35);
      ctx.beginPath();
      ctx.moveTo(-4, height + 4);
      for (let s = 0; s <= samples; s++) {
        const x = (s / samples) * (width + 8) - 4;
        const u = (x / width) * Math.PI * 2 * freq + rollOffset;
        const y = baseY + Math.sin(u) * amp * 0.5 + amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width + 4, height + 4);
      ctx.closePath();
      ctx.fill();
    }
  },
};
