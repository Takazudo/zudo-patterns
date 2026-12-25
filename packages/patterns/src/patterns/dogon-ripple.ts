import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'grid',
    label: 'Grid Cells',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * dogon-ripple — a Dogon-style square grid where concentric nested squares
 * grow and shrink as a circular ripple expands from the centre, each cell's
 * inner square keyed to its distance from centre so a wavefront rolls outward.
 *
 * Motion: cell fill = function of `sin(phase − dist·k)` with single-cycle
 * phase, so the ripple front at t=0 returns at t=4s (seamless outward ripple).
 */
// scheme-mode: indexed — nested squares step through fgColors by distance ring
export const dogonRipple: PatternGenerator = {
  name: 'dogon-ripple',
  displayName: 'Dogon Ripple',
  description: 'A Dogon square grid whose nested inner squares grow and shrink as a circular ripple expands from the centre, a concentric wavefront of geometry rolling outward across the cells',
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
    const grid = Math.round(getParam(options, paramDefs, 'grid'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity scales the grid density.
    const cols = Math.max(4, Math.floor(grid * granularity));
    const cellW = width / cols;
    const rows = Math.max(4, Math.round(height / cellW));
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, 1);
    const cx = (cols - 1) / 2;
    const cy = (rows - 1) / 2;
    const maxDist = Math.hypot(cx, cy) || 1;

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const x = c * cellW;
        const y = r * cellH;
        const dist = Math.hypot(c - cx, r - cy) / maxDist;
        // Outward ripple: 0..1 nested-square fill driven by traveling wave.
        const ripple = 0.5 + 0.5 * Math.sin(phase - dist * Math.PI * 4);
        // Outer cell square.
        ctx.fillStyle = palette[(r + c) % palette.length];
        ctx.fillRect(x, y, cellW + 1, cellH + 1);
        // Inner concentric square whose size pulses with the ripple.
        const inset = (Math.min(cellW, cellH) * 0.5) * (0.15 + 0.7 * ripple);
        ctx.fillStyle = palette[(r + c + 3) % palette.length];
        ctx.fillRect(
          x + cellW * 0.5 - inset,
          y + cellH * 0.5 - inset,
          inset * 2,
          inset * 2,
        );
      }
    }
  },
};
