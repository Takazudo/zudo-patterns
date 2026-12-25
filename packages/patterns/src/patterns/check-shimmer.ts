import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'shimmerStrength',
    label: 'Shimmer Strength',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Check Color',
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
 * check-shimmer — a fixed checkerboard washed by a diagonal band of light that
 * sweeps across it: each cell's check color is brightened toward white by a
 * cosine highlight whose peak position depends on (col + row) and scrolls over
 * the loop, producing a metallic shimmer travelling corner-to-corner. The grid
 * and its colors are otherwise static. Distinct from check-color-swap-pulse
 * (no role swap — a moving brightness crest) and from check-sweep (a soft
 * gradient highlight per-cell, not a hard sweep bar recoloring whole cells).
 */
// scheme-mode: minimal-2 — one fg color brightened by a traveling highlight crest
export const checkShimmer: PatternGenerator = {
  name: 'check-shimmer',
  displayName: 'Check Shimmer',
  description: 'A checkerboard with a diagonal highlight crest sweeping corner-to-corner, giving the squares a traveling metallic shimmer',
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
    const shimmerStrength = getParam(options, paramDefs, 'shimmerStrength');
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const base = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 !== 0) continue;
        // Highlight crest position scrolls along the diagonal index.
        const hl = (1 + Math.cos((col + row) * 0.6 - phase)) / 2;
        ctx.fillStyle = lerpColor(base, '#ffffff', hl * shimmerStrength);
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
