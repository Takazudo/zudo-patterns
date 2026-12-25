import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'swapCycles',
    label: 'Swap Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'colorA',
    label: 'Color A',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * check-color-swap-pulse — a stationary checkerboard whose two square colors
 * cross-fade and trade places: the cells that start as color A morph toward color
 * B while their neighbours morph the other way, then reverse, so the board's
 * light/dark roles pulse in and out without any square moving. Distinct from the
 * sliding variants (no translation) and from shimmer (every cell swaps in unison,
 * not a traveling brightness wave).
 */
// scheme-mode: minimal-2 — two fg colors swap roles via crossfade
export const checkColorSwapPulse: PatternGenerator = {
  name: 'check-color-swap-pulse',
  displayName: 'Check Color Swap Pulse',
  description: 'A still checkerboard whose two square colors cross-fade and trade places in unison, pulsing its light and dark roles inside-out',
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
    const cell = getParam(options, paramDefs, 'cellSize') / granularity;
    const swapCycles = Math.round(getParam(options, paramDefs, 'swapCycles'));
    const aIdx = Math.round(getParam(options, paramDefs, 'colorA'));
    const colorA = fgColors[wrapIndex(aIdx, fgColors.length)];
    const colorB = fgColors[wrapIndex(aIdx + 1, fgColors.length)];

    // mix ∈ [0,1] eased by cosine so t=0 and t=4s both land at mix=0 (seamless).
    const phase = loopPhase(options.timeSec, 4, swapCycles);
    const mix = (1 - Math.cos(phase)) / 2;
    const colorEven = lerpColor(colorA, colorB, mix);
    const colorOdd = lerpColor(colorB, colorA, mix);

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        ctx.fillStyle = (row + col) % 2 === 0 ? colorEven : colorOdd;
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
