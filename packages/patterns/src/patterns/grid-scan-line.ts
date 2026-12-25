import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Weight',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * grid-scan-line — a faint static lattice with a bright horizontal highlight
 * bar that sweeps top-to-bottom like a CRT scan, igniting each grid row as it
 * passes and leaving a short trailing afterglow.
 *
 * Motion: the scan Y position = phase/2π · height, advancing one full top-to-
 * bottom pass over the 4s loop, so t=0 and t=4s coincide (seamless wrap).
 */
// scheme-mode: indexed — base grid uses fg[0]; the moving highlight uses fg[1]
export const gridScanLine: PatternGenerator = {
  name: 'grid-scan-line',
  displayName: 'Grid Scan Line',
  description: 'A dim square lattice swept by a bright horizontal highlight bar that lights up each row in turn like a CRT scan, with a fading afterglow trail',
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
    const lineWidth = Math.round(getParam(options, paramDefs, 'lineWidth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseColor = fgColors[0] ?? bg;
    const hotColor = fgColors[1] ?? baseColor;

    const cell = Math.max(6, 16 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const scanY = (phase / (Math.PI * 2)) * height;

    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = withAlpha(baseColor, 0.35);
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Highlight band + afterglow: rows within reach of the scan line glow.
    const reach = cell * 3;
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      let d = scanY - y;
      if (d < 0) d += height;
      if (d > reach) continue;
      const intensity = 1 - d / reach;
      ctx.lineWidth = lineWidth + 1;
      ctx.strokeStyle = withAlpha(hotColor, 0.15 + 0.75 * intensity);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
