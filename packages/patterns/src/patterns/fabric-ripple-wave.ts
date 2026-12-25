import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Ripple Depth',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * fabric-ripple-wave — a woven check grid that appears to billow: a sinusoidal
 * shading wave travels horizontally across the cloth, lightening the crests and
 * darkening the troughs of each column so the flat weave reads as rippling fabric
 * caught in a draft.
 *
 * Motion: the wave's horizontal phase advances an integer number of full
 * traversals over the 4s loop, so the ripple field is identical at t=0 and t=4s
 * (seamless). The weave cells never move; rand only shuffles the palette. The
 * ripple phase is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — check cells alternate two fgColors; the ripple lerps each toward bg or its darker self
export const fabricRippleWave: PatternGenerator = {
  name: 'fabric-ripple-wave',
  displayName: 'Fabric Ripple Wave',
  description: 'A woven check grid that billows as a sinusoidal shading wave travels across it, lightening crests and darkening troughs so the flat cloth reads as rippling fabric',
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
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const a = palette[0];
    const b = palette[1 % palette.length];
    const dark = palette[2 % palette.length];

    // Granularity scales the check resolution.
    const cells = Math.max(6, Math.round(14 * granularity));
    const cw = width / cells;
    const ch = height / cells;

    const phase = loopPhase(options.timeSec, 4, rippleCycles);
    // Spatial wavelength: ~2 full waves across the canvas.
    const waveK = (Math.PI * 2 * 2) / cells;

    for (let col = 0; col < cells + 4; col++) {
      // Column-wide ripple offset: a sine wave travelling in +x over time.
      const s = Math.sin(col * waveK - phase);
      for (let row = 0; row < cells + 4; row++) {
        const overUnder = (row + col) % 2 === 0;
        const base = overUnder ? a : b;
        // Positive crest → toward bg (highlight); negative trough → toward dark.
        const shade = s >= 0
          ? lerpColor(base, bg, amplitude * 0.6 * s)
          : lerpColor(base, dark, amplitude * 0.6 * -s);
        ctx.fillStyle = shade;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
