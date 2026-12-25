import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'minFill',
    label: 'Minimum Fill',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'breatheCycles',
    label: 'Breathe Cycles',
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
 * check-pulse-breathe — a checkerboard whose filled squares breathe: each check
 * tile shrinks and grows about its own center over the loop, fill fraction easing
 * from `minFill` up to full and back, so the dark gaps between checks widen and
 * close rhythmically like the cloth inhaling. The grid lattice stays fixed; only
 * each tile's drawn size pulses. Distinct from check-breathing-scale (which scales
 * the whole grid CELL period) — here the lattice is fixed and each square's FILL pulses.
 */
// scheme-mode: minimal-2 — bg + one fg color, each check square's fill fraction breathes
export const checkPulseBreathe: PatternGenerator = {
  name: 'check-pulse-breathe',
  displayName: 'Check Pulse Breathe',
  description: 'A checkerboard whose squares shrink and swell in place, the gaps between checks widening and closing as the cloth seems to breathe',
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
    const minFill = getParam(options, paramDefs, 'minFill');
    const breatheCycles = Math.round(getParam(options, paramDefs, 'breatheCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // fill ∈ [minFill, 1], cosine-eased so t=0 ≡ t=4s (at minFill) — seamless.
    const phase = loopPhase(options.timeSec, 4, breatheCycles);
    const fill = minFill + (1 - minFill) * (1 - Math.cos(phase)) / 2;
    const inset = (cell * (1 - fill)) / 2;
    const sq = cell - inset * 2;

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cell + ox + inset, row * cell + oy + inset, sq, sq);
        }
      }
    }
  },
};
