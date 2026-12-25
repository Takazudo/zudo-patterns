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
    label: 'Ripple Amplitude',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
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
 * check-wave-ripple — a checkerboard whose rows are horizontally displaced by a
 * radial sine ripple emanating from the canvas center: each cell shifts by an
 * amount driven by its distance from center and a phase that travels outward
 * over the loop, so concentric rings of cells slosh side to side like a stone
 * dropped in a tiled pool. Distinct from check-wave-warp's per-axis warp — here
 * the displacement is a CONCENTRIC radial wavefront, not an independent x/y warp.
 */
// scheme-mode: minimal-2 — bg + one fg check color, rows ride a radial ripple
export const checkWaveRipple: PatternGenerator = {
  name: 'check-wave-ripple',
  displayName: 'Check Wave Ripple',
  description: 'A checkerboard rippling in concentric rings from the center, cells sloshing side to side like a stone dropped in a tiled pool',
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

    // phase wraps a whole number of turns over the loop → sin is seamless.
    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const cx = width / 2;
    const cy = height / 2;
    const ringPeriod = cell * 4;

    const cols = Math.ceil(width / cell) + 8;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      const yc = row * cell + cell / 2;
      // Distance of this row from center drives an outward-traveling ripple.
      const dist = Math.abs(yc - cy);
      const shift = Math.sin((dist / ringPeriod) * Math.PI * 2 - phase) * amplitude * cell;
      for (let col = -4; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          const xc = col * cell + cx % cell;
          // Scale displacement by horizontal distance so the wavefront is radial.
          const radialScale = 1 - Math.min(1, Math.abs(xc - cx) / (width * 0.75)) * 0.5;
          ctx.fillRect(col * cell + shift * radialScale, row * cell, cell, cell);
        }
      }
    }
  },
};
