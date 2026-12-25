import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Base Cell Size',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Square Color',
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
 * check-breathing-scale — a checkerboard anchored at the canvas center whose
 * filled squares inflate and deflate within their fixed grid cells: every "on"
 * cell draws a concentric square that swells toward the full cell then shrinks
 * back, so the checker appears to breathe in place. The grid lattice stays put;
 * only the fill coverage pulses. Distinct from check-color-swap-pulse (color is
 * constant, geometry pulses) and from twinkle (every cell breathes in unison,
 * not a scattered blink).
 */
// scheme-mode: minimal-2 — one fg square color, fill coverage pulses
export const checkBreathingScale: PatternGenerator = {
  name: 'check-breathing-scale',
  displayName: 'Check Breathing Scale',
  description: 'Checkerboard squares inflating and deflating inside their fixed cells so the whole board breathes in place',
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
    const breathDepth = getParam(options, paramDefs, 'breathDepth');
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // coverage ∈ [1−depth, 1], cosine-eased so t=0 ≡ t=4s (full size) — seamless.
    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const coverage = 1 - breathDepth * (1 - Math.cos(phase)) / 2;
    const size = cell * coverage;
    const inset = (cell - size) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cell + inset, row * cell + inset, size, size);
        }
      }
    }
  },
};
