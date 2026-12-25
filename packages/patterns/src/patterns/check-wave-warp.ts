import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Warp Amplitude',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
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
 * check-wave-warp — a checkerboard whose columns ride a horizontal sine wave: a
 * crest of vertical displacement travels left-to-right across the grid, so the
 * checker appears to ripple like cloth on a breeze. Each column's squares shift
 * up/down by a phase that depends on its x-position, and the whole wave scrolls
 * over the loop. Distinct from breathing-scale (cells keep their size) and from
 * the flat sliding variants (the deformation is non-rigid / undulating).
 */
// scheme-mode: minimal-2 — checker columns vertically warped by a traveling sine
export const checkWaveWarp: PatternGenerator = {
  name: 'check-wave-warp',
  displayName: 'Check Wave Warp',
  description: 'A checkerboard rippling like cloth as a vertical-displacement sine crest travels across its columns',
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
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const amp = cell * amplitude;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let col = -2; col < cols; col++) {
      // Each column's vertical offset is a sine of its index, scrolled by phase.
      const dy = Math.sin((col / 3) - phase) * amp;
      for (let row = -2; row < rows; row++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cell, row * cell + dy, cell, cell);
        }
      }
    }
  },
};
