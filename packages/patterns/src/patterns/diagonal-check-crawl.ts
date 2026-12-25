import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeSize',
    label: 'Diagonal Band Size',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'crawlCycles',
    label: 'Crawl Cycles',
    min: 1,
    max: 4,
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
 * diagonal-check-crawl — a diagonally-oriented check (the light/dark test is
 * `(floor((x+y)/s) + floor((x−y)/s)) % 2`, a 45°-rotated checkerboard) that crawls
 * along one diagonal axis. The (x+y) lattice advances exactly two band widths over
 * the loop so the rotated board re-aligns seamlessly; travel is applied to a single
 * axis so a one-band shift visibly flips the board (a symmetric both-axes shift
 * would be parity-invisible). Distinct from check-marching-diagonal (an upright
 * board with a diagonal travel vector) — here the CHECK ITSELF is rotated 45°.
 */
// scheme-mode: minimal-2 — bg + one fg color, a 45°-rotated check crawls along the diagonal
export const diagonalCheckCrawl: PatternGenerator = {
  name: 'diagonal-check-crawl',
  displayName: 'Diagonal Check Crawl',
  description: 'A diagonally-rotated checkerboard of lozenges crawling steadily along its main diagonal, re-aligning seamlessly each loop',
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
    const s = getParam(options, paramDefs, 'stripeSize') / granularity;
    const crawlCycles = Math.round(getParam(options, paramDefs, 'crawlCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // travel ∈ [0, 2·s·cycles): a 2-band shift restores the rotated check phase.
    // Applied to ONE diagonal axis only — shifting BOTH axes by the same amount
    // moves the (a+b) parity sum by an even number at every integer-band offset,
    // which is parity-invisible (the half-loop would equal t=0). Single-axis travel
    // makes a one-band shift flip the board, so t=0 ≠ t=2.
    const phase = loopPhase(options.timeSec, 4, crawlCycles);
    const travel = (phase / (Math.PI * 2)) * (s * 2);

    // Sample on a fine pixel grid; the rotated-check predicate is cheap.
    const step = Math.max(2, Math.round(s / 4));
    ctx.fillStyle = fg;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const a = Math.floor((x + y - travel) / s);
        const b = Math.floor((x - y) / s);
        if ((a + b) % 2 === 0) {
          ctx.fillRect(x, y, step, step);
        }
      }
    }
  },
};
