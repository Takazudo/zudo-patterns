import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Swell Bands',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Swell Height',
    min: 0.02,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * swell-roll-tide — horizontal swell bands whose crests roll sideways while the
 * whole stack lifts and sinks like an incoming tide, combining a lateral phase
 * drift with a slow vertical breathing of the band heights.
 *
 * Motion: each band's sine crest is shifted by `phase` (lateral roll) and its
 * baseline raised by a second `tide` term; both run integer cycles over the 4s
 * loop so t=0 and t=4s coincide (seamless). rand only sets band colours.
 */
// scheme-mode: indexed — stacked swell bands cycle through fgColors top to bottom
export const swellRollTide: PatternGenerator = {
  name: 'swell-roll-tide',
  displayName: 'Swell Roll Tide',
  description: 'Horizontal swell bands whose crests roll sideways while the whole stack slowly lifts and sinks like an incoming tide',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (thinner) bands into the same vertical span.
    const count = Math.max(2, Math.round(bands * granularity));
    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const tide = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const bandH = height / count;
    const amp = amplitude * height;
    const lift = Math.sin(tide) * bandH * 0.4;
    const segments = Math.max(24, Math.floor(48 * granularity));

    // Bottom-up so each band's crest covers the one below (filled swells).
    for (let i = count; i >= 0; i--) {
      const baseY = i * bandH + lift;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      ctx.moveTo(width, height);
      ctx.lineTo(0, height);
      for (let s = 0; s <= segments; s++) {
        const x = (s / segments) * width;
        const k = (x / width) * Math.PI * 2;
        const y = baseY + Math.sin(k * 1.5 + phase + i * 0.6) * amp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
