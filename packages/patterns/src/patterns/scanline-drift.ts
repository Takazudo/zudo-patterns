import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lines',
    label: 'Scanline Count',
    min: 16,
    max: 80,
    step: 1,
    defaultValue: 40,
  },
  granularityParam(),
];

/**
 * scanline-drift — a retro CRT/VHS look: dense horizontal scanlines plus a
 * brighter "rolling bar" of vertical-hold mistiming that drifts steadily down
 * the screen, the way an unsynced analog monitor rolls.
 *
 * Motion: the bright roll-bar centre is positioned by phase and wraps vertically
 * once per 4s loop (loopPhase, cycles=1) so it re-enters the top seamlessly as
 * it leaves the bottom. Line spacing/colors are fixed (structural via rand).
 */
// scheme-mode: indexed — scanlines tint between two fgColors; roll-bar brightens
export const scanlineDrift: PatternGenerator = {
  name: 'scanline-drift',
  displayName: 'Scanline Drift',
  description: 'Dense CRT scanlines with a brighter vertical-hold roll-bar that drifts steadily down the screen like an unsynced analog monitor',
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
    const baseLines = Math.round(getParam(options, paramDefs, 'lines'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales scanline density.
    const lines = Math.max(8, Math.round(baseLines * granularity));
    const lineH = height / lines;

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const tintA = palette[0];
    const tintB = palette[palette.length > 1 ? 1 : 0];

    // Roll-bar centre sweeps top→bottom once per loop, wrapping seamlessly.
    const rollCenter = (phase / (Math.PI * 2)) * height;
    const rollHalf = height * 0.18;

    for (let i = 0; i < lines + 4; i++) {
      const y = i * lineH;
      const base = lerpColor(tintA, tintB, (i % 2 === 0 ? 0 : 1));
      // Distance to the rolling bar (wrapped) → extra brightness near it.
      let d = Math.abs(y - rollCenter);
      d = Math.min(d, Math.abs(y - rollCenter + height), Math.abs(y - rollCenter - height));
      const glow = d < rollHalf ? 1 - d / rollHalf : 0;
      ctx.fillStyle = lerpColor(base, '#ffffff', glow * 0.7);
      ctx.fillRect(0, y, width, lineH * 0.6);
    }
  },
};
