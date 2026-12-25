import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineCount',
    label: 'Line Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Wave Amplitude',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * wave-displaced-lines — evenly spaced vertical rules each bent by a sine wave
 * whose crest travels downward, so the field ripples like a hanging bead curtain
 * caught in a breeze.
 *
 * Motion: the wave's temporal phase advances one full cycle over the 4s loop,
 * sending the crest down the canvas and returning every column to its t=0 bend
 * at t=4s (seamless).
 */
// scheme-mode: indexed — each vertical line takes a different fgColor
export const waveDisplacedLines: PatternGenerator = {
  name: 'wave-displaced-lines',
  displayName: 'Wave Displaced Lines',
  description: 'Vertical rules bow side to side as a sine crest travels down the canvas, rippling like a bead curtain in a breeze',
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
    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies line density.
    const lines = Math.max(2, Math.round(lineCount * granularity));
    const colGap = width / lines;
    const lineW = Math.max(1, colGap * 0.34);
    const phase = loopPhase(options.timeSec, 4, 1);
    // Two crests stacked vertically; finer slices give a smooth bend.
    const steps = Math.max(24, Math.floor(height / 2));

    for (let c = 0; c <= lines; c++) {
      const baseX = c * colGap;
      ctx.fillStyle = palette[c % palette.length];
      ctx.beginPath();
      ctx.moveTo(baseX, 0);
      for (let s = 0; s <= steps; s++) {
        const y = (s / steps) * height;
        // Travelling wave: spatial term down the column + the temporal phase.
        const dx = Math.sin((y / height) * Math.PI * 4 - phase + c * 0.4) * amplitude;
        ctx.lineTo(baseX + dx, y);
      }
      for (let s = steps; s >= 0; s--) {
        const y = (s / steps) * height;
        const dx = Math.sin((y / height) * Math.PI * 4 - phase + c * 0.4) * amplitude;
        ctx.lineTo(baseX + dx + lineW, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
