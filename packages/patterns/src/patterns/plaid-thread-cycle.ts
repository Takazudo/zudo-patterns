import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadSize',
    label: 'Thread Spacing',
    min: 8,
    max: 56,
    step: 1,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'cycleRate',
    label: 'Color Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'bandAlpha',
    label: 'Thread Alpha',
    min: 0.3,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.55,
  },
  granularityParam(),
];

/**
 * plaid-thread-cycle — a woven plaid of crossed translucent vertical and
 * horizontal thread bands whose colors continuously rotate through the fg
 * palette: each band lerps from its palette slot toward the next, so the whole
 * weave cycles hue without any band ever moving. The overlap math (single-band
 * vs double-band darkening) is preserved every frame. Distinct from gingham-fade
 * (which breathes ALPHA on one fixed color) — here position is fixed and HUE travels.
 */
// scheme-mode: indexed — vertical & horizontal threads cycle through fgColors over time
export const plaidThreadCycle: PatternGenerator = {
  name: 'plaid-thread-cycle',
  displayName: 'Plaid Thread Cycle',
  description: 'Crossed translucent plaid threads whose colors rotate continuously through the palette so the woven cloth shifts hue in place',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'threadSize') / granularity;
    const cycleRate = Math.round(getParam(options, paramDefs, 'cycleRate'));
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');

    // Continuous palette index: t=0 lands on slot 0 and t=4s lands on slot
    // (cycleRate·len) which is the same color — seamless hue loop.
    const phase = loopPhase(options.timeSec, 4, cycleRate);
    const len = fgColors.length;
    const u = (phase / (Math.PI * 2)) * len;
    const lo = Math.floor(u);
    const frac = u - lo;
    const vColor = lerpColor(fgColors[wrapIndex(lo, len)], fgColors[wrapIndex(lo + 1, len)], frac);
    // Horizontal threads trail the vertical ones by half the palette for contrast.
    const hShift = len / 2;
    const hColor = lerpColor(
      fgColors[wrapIndex(lo + Math.floor(hShift), len)],
      fgColors[wrapIndex(lo + Math.floor(hShift) + 1, len)],
      frac,
    );

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = withAlpha(vColor, bandAlpha);
    for (let col = -2; col < cols; col++) {
      if (col % 2 === 0) ctx.fillRect(col * cell + ox, 0, cell, height);
    }
    ctx.fillStyle = withAlpha(hColor, bandAlpha);
    for (let row = -2; row < rows; row++) {
      if (row % 2 === 0) ctx.fillRect(0, row * cell + oy, width, cell);
    }
  },
};
