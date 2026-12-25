import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * tile-twinkle — a mosaic grid where individual tiles brighten and dim out of
 * sync, so scattered tiles glint on and off like sunlight catching a few glass
 * mosaic pieces at a time.
 *
 * Motion: each tile owns a fixed random phase offset (from rand, structural);
 * its brightness is a raised cosine of (loopPhase + that offset), so tiles peak
 * at different moments and the twinkle never blanks the whole grid. rand seeds
 * the offsets and colors ONLY — it is never advanced for the animation itself.
 */
// scheme-mode: indexed — each tile keeps a palette color and twinkles on its own phase
export const tileTwinkle: PatternGenerator = {
  name: 'tile-twinkle',
  displayName: 'Tile Twinkle',
  description: 'A glass-mosaic grid where scattered tiles glint brighter and fade on their own staggered phases, like light catching a few pieces at a time',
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
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ts = Math.max(5, Math.round(tileSize / granularity));
    const gap = Math.max(1, Math.round(ts * 0.14));

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // rand structural only: fixed per-tile phase offset + base color.
        const offset = rand() * Math.PI * 2;
        const base = palette[Math.floor(rand() * palette.length) % palette.length];
        // Raised cosine 0..1, peaking once per twinkle cycle at this tile's offset.
        const glint = (1 + Math.cos(phase - offset)) / 2;
        // Sharpen so most tiles sit dim and only a few peak bright.
        const intensity = Math.pow(glint, 3);
        ctx.fillStyle = intensity > 0.04 ? lighten(base, intensity * 0.7) : base;
        ctx.fillRect(c * ts, r * ts, ts - gap, ts - gap);
      }
    }
  },
};
