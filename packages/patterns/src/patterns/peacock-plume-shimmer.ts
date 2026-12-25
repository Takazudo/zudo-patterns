import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Plume Columns',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * peacock-plume-shimmer — overlapping peacock tail-feather eyes (the mayura
 * motif central to Indian art), each ocellus ringed in iridescent bands that
 * shimmer and the whole plume breathing as the bird fans its tail.
 *
 * Motion: each eye's iridescent rings cycle hue-brightness with `sin(ring −
 * phase)` and the plume scale breathes with `phase`; both seamless at t=4s.
 */
// scheme-mode: indexed — ring bands cycle through fgColors, eye core toward bg
export const peacockPlumeShimmer: PatternGenerator = {
  name: 'peacock-plume-shimmer',
  displayName: 'Peacock Plume Shimmer',
  description: 'Overlapping peacock tail-feather eyes whose iridescent concentric rings shimmer in sequence while the plume gently breathes as the bird fans its tail',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // granularity multiplies plume density (zoom control); =1 keeps the default look.
    const effCols = Math.max(1, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / (cell * 0.8)) + 1;
    const phase = loopPhase(options.timeSec, 4, 1);
    const rings = 5;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < effCols + 1; c++) {
        // Brick-offset rows for interlocking plumes.
        const cx = c * cell + (r % 2 ? cell * 0.5 : 0);
        const cy = (r + 0.5) * cell * 0.8;
        // Plume breathes open and shut.
        const breathe = 1 + 0.08 * Math.sin(phase + (r + c) * 0.4);
        const maxR = cell * 0.46 * breathe;

        // Outer iridescent rings from outside in.
        for (let k = rings - 1; k >= 0; k--) {
          const rr = maxR * ((k + 1) / rings);
          const band = palette[(c + r + k) % palette.length];
          // Shimmer travels inward over the loop.
          const lit = 0.5 + 0.5 * Math.sin(k * 1.1 - phase * 2 + (r + c) * 0.3);
          ctx.fillStyle = lerpColor(lerpColor(band, bg, 0.25), band, lit);
          ctx.beginPath();
          ctx.ellipse(cx, cy, rr * 0.8, rr, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        // Eye core (dark pupil).
        ctx.fillStyle = lerpColor(palette[(c + r) % palette.length], bg, 0.55);
        ctx.beginPath();
        ctx.ellipse(cx, cy, maxR * 0.16, maxR * 0.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
