import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lanes',
    label: 'Ticker Lanes',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'fillRatio',
    label: 'Block Fill',
    min: 0.3,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * ticker-scroll — stacked horizontal lanes of unequal-length blocks that slide
 * leftward at lane-specific speeds, evoking a stock ticker or news-crawl board.
 *
 * Motion: every lane translates left by a whole-number multiple of its tile
 * period over the 4s loop (faster lanes complete more periods), so each lane
 * loops seamlessly and the t=0 frame equals the t=4s frame.
 */
// scheme-mode: indexed — each lane's blocks take a different fgColor
export const tickerScroll: PatternGenerator = {
  name: 'ticker-scroll',
  displayName: 'Ticker Scroll',
  description: 'Stacked lanes of blocks slide leftward at lane-specific speeds like a stock ticker or news-crawl board',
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
    const lanes = Math.round(getParam(options, paramDefs, 'lanes'));
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies lane count (denser stacking of crawl rows).
    const laneCount = Math.max(2, Math.round(lanes * granularity));
    const laneH = height / laneCount;
    const blockH = Math.max(1, laneH * 0.7);
    const phaseNorm = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    for (let l = 0; l < laneCount; l++) {
      const y = l * laneH + (laneH - blockH) / 2;
      // Structural-only rand: per-lane tile period and integer speed (fixed count).
      const period = width * (0.18 + 0.22 * rand());
      const speedMul = 1 + Math.floor(rand() * 3);
      const blockW = period * fillRatio;
      // Integer-multiple translation keeps the lane loop seamless.
      const offset = phaseNorm * speedMul * period;
      ctx.fillStyle = palette[l % palette.length];
      // Over-scan +4 tiles past both edges so the leftward wrap is hidden.
      for (let x = -period * 2; x < width + period * 2; x += period) {
        ctx.fillRect(x - offset, y, blockW, blockH);
      }
    }
  },
};
