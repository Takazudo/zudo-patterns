import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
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
  granularityParam(),
];

/**
 * asanoha-shimmer — the interlocking asanoha (麻の葉) hemp-leaf lattice with a
 * diagonal band of light sweeping across it, so the six-point star mesh shimmers
 * and glints as the highlight travels over the grid.
 *
 * Motion: a moving diagonal highlight (loopPhase) brightens each star spoke as
 * the band passes over it; the band wraps once per loop for seamless shimmer.
 */
// scheme-mode: indexed — lattice spokes use fgColors, brightened toward bg by the moving highlight
export const asanohaShimmer: PatternGenerator = {
  name: 'asanoha-shimmer',
  displayName: 'Asanoha Shimmer',
  description: 'The interlocking hemp-leaf star lattice with a diagonal band of light sweeping across it, glinting each six-point star as the highlight travels',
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
    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);

    // Granularity scales the lattice density: higher granularity = more, smaller cells.
    const cells = Math.max(2, Math.round(cellCount * granularity));
    const size = Math.min(width, height) / cells;
    const cols = Math.ceil(width / size) + 4;
    const rows = Math.ceil(height / (size * 0.5)) + 4;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const baseInk = palette[0];
    ctx.lineWidth = Math.max(1, size / 18);

    // Highlight position travels diagonally across the canvas, wrapping per loop.
    const sweep = (phase / (Math.PI * 2)) % 1;

    const r = size / 2;
    for (let row = 0; row < rows; row++) {
      const oy = row * size * 0.5;
      const xShift = row % 2 === 0 ? 0 : size / 2;
      for (let col = 0; col < cols; col++) {
        const ox = col * size + xShift;
        // Diagonal coordinate (0..1) of this cell determines shimmer proximity.
        const diag = ((ox + oy) / (width + height) - sweep + 1) % 1;
        // Bright when the moving band is near (diag close to 0 or 1).
        const band = Math.max(0, 1 - Math.abs(diag < 0.5 ? diag : diag - 1) * 6);
        const lineColor = lerpColor(baseInk, bg, band * 0.85);
        ctx.strokeStyle = lineColor;

        // Six radiating spokes form the hemp-leaf star.
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox + Math.cos(a) * r, oy + Math.sin(a) * r);
          ctx.stroke();
        }
        // Connecting diamond edges between alternate spoke tips.
        ctx.strokeStyle = lerpColor(palette[(col + 1) % palette.length], bg, band * 0.85);
        for (let k = 0; k < 6; k++) {
          const a0 = (k / 6) * Math.PI * 2 + Math.PI / 6;
          const a1 = ((k + 1) / 6) * Math.PI * 2 + Math.PI / 6;
          ctx.beginPath();
          ctx.moveTo(ox + Math.cos(a0) * r, oy + Math.sin(a0) * r);
          ctx.lineTo(ox + Math.cos(a1) * r, oy + Math.sin(a1) * r);
          ctx.stroke();
        }
      }
    }
  },
};
