import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'panes',
    label: 'Glass Panes',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * refraction-shimmer-sweep — a tinted glass field of vertical panes with a
 * bright diagonal refraction band that sweeps left-to-right and wraps.
 *
 * Motion: the shimmer band's centre travels a full canvas-width over the 4s
 * loop (×sweepCycles), so each pane brightens then dims as the band passes —
 * the wrap means t=0 and t=4s share the same band position (seamless).
 */
// scheme-mode: indexed — each pane samples a fixed fgColor, brightened toward white as the band crosses
export const refractionShimmerSweep: PatternGenerator = {
  name: 'refraction-shimmer-sweep',
  displayName: 'Refraction Shimmer Sweep',
  description: 'Tinted vertical glass panes with a bright diagonal refraction band that sweeps across the surface and wraps seamlessly',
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
    const panes = Math.round(getParam(options, paramDefs, 'panes'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity subdivides each pane into vertical strips for a smoother
    // refraction gradient (higher granularity = finer strips).
    const strips = Math.max(2, Math.floor(4 * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    // Band centre in [0,1) of canvas width, advancing with phase.
    const bandCenter = (phase / (Math.PI * 2)) % 1;

    const paneW = width / panes;
    const stripW = paneW / strips;

    for (let p = 0; p < panes + 4; p++) {
      const base = palette[p % palette.length];
      for (let s = 0; s < strips; s++) {
        const x = p * paneW + s * stripW;
        const u = (x + stripW / 2) / width;
        // Diagonal: the band leans by adding a fraction of the vertical.
        // Distance from this strip to the moving band centre (wrapped).
        let d = Math.abs(((u - bandCenter + 1) % 1));
        if (d > 0.5) d = 1 - d;
        const glow = Math.max(0, 1 - d * 6);
        ctx.fillStyle = lerpColor(base, '#ffffff', glow * 0.85);
        // Diagonal lean: shear the strip's top edge.
        const lean = (u - 0.5) * height * 0.18;
        ctx.beginPath();
        ctx.moveTo(x, lean);
        ctx.lineTo(x + stripW, lean);
        ctx.lineTo(x + stripW, height + lean);
        ctx.lineTo(x, height + lean);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
