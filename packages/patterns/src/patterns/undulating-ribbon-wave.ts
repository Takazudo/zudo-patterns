import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Ribbon Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'undulateCycles',
    label: 'Undulate Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * undulating-ribbon-wave — a set of thick horizontal ribbons that flex up and
 * down as a travelling sine runs along them, like silk banners rippling in a
 * steady breeze; each ribbon keeps constant thickness while its centre line
 * undulates.
 *
 * Motion: the wave along each ribbon is offset by `phase` (integer cycles over
 * 4s) so the ripple travels and reseats seamlessly. rand only fixes each
 * ribbon's colour.
 */
// scheme-mode: indexed — ribbons cycle through fgColors top to bottom
export const undulatingRibbonWave: PatternGenerator = {
  name: 'undulating-ribbon-wave',
  displayName: 'Undulating Ribbon Wave',
  description: 'Thick horizontal silk ribbons that flex up and down as a travelling sine runs along them, each keeping constant width while its centre line ripples',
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
    const ribbons = Math.round(getParam(options, paramDefs, 'ribbons'));
    const waviness = Math.round(getParam(options, paramDefs, 'waviness'));
    const undulateCycles = Math.round(getParam(options, paramDefs, 'undulateCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, undulateCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity sharpens the ribbon edges with more sample columns.
    const cols = Math.max(48, Math.floor(160 * granularity));
    const step = width / cols;

    const count = ribbons + 4;
    const slot = height / ribbons;
    const thickness = slot * 0.62;
    const amp = slot * 0.45;

    for (let i = 0; i < count; i++) {
      const centerBase = (i + 0.5) * slot;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      // Top edge left→right.
      for (let c = 0; c <= cols; c++) {
        const x = c * step;
        const u = (x / width) * Math.PI * 2 * waviness;
        const cy = centerBase + Math.sin(u - phase + i * 0.7) * amp;
        const y = cy - thickness / 2;
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Bottom edge right→left.
      for (let c = cols; c >= 0; c--) {
        const x = c * step;
        const u = (x / width) * Math.PI * 2 * waviness;
        const cy = centerBase + Math.sin(u - phase + i * 0.7) * amp;
        ctx.lineTo(x, cy + thickness / 2);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
