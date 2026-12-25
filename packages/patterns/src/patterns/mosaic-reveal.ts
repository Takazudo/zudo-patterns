import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tesseraSize',
    label: 'Tessera Size',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * mosaic-reveal — a mosaic that fills in from the center outward: tesserae pop
 * into place in expanding rings as a circular reveal front sweeps out from the
 * middle, reaches the corners, then resets and sweeps again.
 *
 * Motion: a reveal radius grows with loopPhase; a tile's scale eases from 0 to
 * full as the front passes its distance-to-center. Tiles beyond the front are
 * still tiny (not yet revealed); behind it they sit at full size.
 */
// scheme-mode: indexed — tesserae take palette colors and scale in as the front passes
export const mosaicReveal: PatternGenerator = {
  name: 'mosaic-reveal',
  displayName: 'Mosaic Reveal',
  description: 'A mosaic that materializes from the center outward, each tessera popping to full size in expanding rings as a circular reveal front sweeps to the corners',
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

    const { width, height } = options;
    const tesseraSize = getParam(options, paramDefs, 'tesseraSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ts = Math.max(5, Math.round(tesseraSize / granularity));
    const gap = Math.max(1, Math.round(ts * 0.15));

    const phase = loopPhase(options.timeSec, 4, 1);
    const progress = phase / (2 * Math.PI); // 0..1

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.hypot(width / 2, height / 2);
    const easeWidth = maxDist * 0.28;
    // Baseline reveal so the still-frame (t=0) already shows the center cluster;
    // the front then expands out to fully cover at progress=1 and loops back.
    const front = easeWidth + progress * maxDist * 1.15;

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const px = c * ts + ts / 2;
        const py = r * ts + ts / 2;
        const dist = Math.hypot(px - cx, py - cy);
        // Local reveal 0..1: tiles within (front - easeWidth) are full size.
        const local = Math.min(1, Math.max(0, (front - dist) / easeWidth));
        const ease = local * local * (3 - 2 * local); // smoothstep
        const size = (ts - gap) * ease;
        if (size < 0.5) continue;
        const inset = (ts - gap - size) / 2;
        ctx.fillStyle = palette[((r * 13 + c * 5) % palette.length + palette.length) % palette.length];
        ctx.fillRect(c * ts + inset, r * ts + inset, size, size);
      }
    }
  },
};
