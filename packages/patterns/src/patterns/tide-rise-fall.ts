import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ripples',
    label: 'Surface Ripples',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'tideRange',
    label: 'Tide Range',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'tideCycles',
    label: 'Tide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * tide-rise-fall — a single rippled waterline that rises and sinks across the
 * canvas, filling the lower half with water colour and leaving the upper half
 * dry; the surface keeps a small travelling chop while the mean level breathes
 * up and down like a tide.
 *
 * Motion: mean waterline = mid + tideRange·sin(phase); surface chop scrolls
 * with the same `phase`. Integer tide cycles over the 4s loop → seamless. rand
 * only chooses the water and chop accent colours.
 */
// scheme-mode: indexed — water fill + foam accent drawn from fgColors
export const tideRiseFall: PatternGenerator = {
  name: 'tide-rise-fall',
  displayName: 'Tide Rise & Fall',
  description: 'A single rippled waterline that rises and sinks like a tide, flooding the lower canvas while a travelling chop scrolls along its surface',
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
    const ripples = Math.round(getParam(options, paramDefs, 'ripples'));
    const tideRange = getParam(options, paramDefs, 'tideRange');
    const tideCycles = Math.round(getParam(options, paramDefs, 'tideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, tideCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const water = palette[0];
    const foam = palette[1 % palette.length];

    // Granularity sharpens the surface by sampling more horizontal columns.
    const cols = Math.max(48, Math.floor(170 * granularity));
    const step = width / cols;

    const meanLevel = height * 0.5 + Math.sin(phase) * (tideRange * height);
    const chopAmp = height * 0.05;

    // Water body. The surface chop scrolls one period per loop (`phase`),
    // decoupled from the slower tidal mean so t=0 and the loop half-point are
    // not coincidentally identical, while both still reseat at t=4s.
    ctx.fillStyle = water;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let c = 0; c <= cols; c++) {
      const x = c * step;
      const u = (x / width) * Math.PI * 2 * ripples;
      const y = meanLevel + Math.sin(u - phase) * chopAmp;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fill();

    // Foam crest line riding on top of the surface.
    ctx.strokeStyle = lerpColor(foam, water, 0.15);
    ctx.lineWidth = Math.max(1, height * 0.012);
    ctx.beginPath();
    for (let c = 0; c <= cols; c++) {
      const x = c * step;
      const u = (x / width) * Math.PI * 2 * ripples;
      const y = meanLevel + Math.sin(u - phase) * chopAmp;
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  },
};
