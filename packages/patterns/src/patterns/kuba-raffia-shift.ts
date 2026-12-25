import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'units',
    label: 'Raffia Units',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * kuba-raffia-shift — interlocking Kuba-cloth raffia squares laid in a half-drop
 * brick courses, where alternating courses slide horizontally in opposite
 * directions so the woven raffia tiles appear to shift past one another like the
 * two faces of a plaited mat.
 *
 * Motion: even/odd courses translate by `±frac(phase)·unit` over the 4s loop; the
 * scrolling fractional phase guarantees t=0 differs from any later frame and
 * t=0 == t=4s (seamless), with one full unit of travel per course per loop.
 */
// scheme-mode: indexed — raffia squares and their cut-pile centres from fgColors
export const kubaRaffiaShift: PatternGenerator = {
  name: 'kuba-raffia-shift',
  displayName: 'Kuba Raffia Shift',
  description: 'Interlocking Kuba-cloth raffia squares in brick courses where alternating rows slide horizontally in opposite directions, the plaited tiles shifting past one another like the two faces of a woven mat',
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
    const units = Math.round(getParam(options, paramDefs, 'units'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const unit = width / units;
    // Granularity controls how many raffia courses stack down the cloth.
    const courses = Math.max(3, Math.floor((height / unit) * granularity));
    const courseH = height / courses;

    // Fractional scrolling phase in [0,1): t=0 != t=2, t=0 == t=4 (seamless).
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    for (let row = 0; row < courses; row++) {
      const y = row * courseH;
      const dir = row % 2 === 0 ? 1 : -1;
      const shift = dir * phase * unit;
      for (let col = -2; col < units + 2; col++) {
        // Wrap so a tile leaving one edge re-enters the other (no bg gap).
        const x = (((col * unit + shift) % width) + width) % width - unit;
        const idx = (((col + row * 2) % palette.length) + palette.length) % palette.length;
        const sq = palette[idx];
        const pile = palette[(idx + 4) % palette.length];
        // Raffia square with a recessed cut-pile centre.
        ctx.fillStyle = sq;
        ctx.fillRect(x, y, unit + 1, courseH + 1);
        ctx.fillStyle = pile;
        ctx.fillRect(x + unit * 0.22, y + courseH * 0.22, unit * 0.56, courseH * 0.56);
        ctx.fillStyle = sq;
        ctx.fillRect(x + unit * 0.4, y + courseH * 0.4, unit * 0.2, courseH * 0.2);
      }
    }
  },
};
