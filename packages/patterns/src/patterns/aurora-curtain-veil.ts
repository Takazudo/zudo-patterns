import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'curtains',
    label: 'Curtain Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway Amplitude',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

/**
 * aurora-curtain-veil — vertical hanging sheets of aurora light. Each curtain
 * is a tall vertical gradient band whose horizontal position sways on a sine
 * keyed to the loop phase, and whose top-to-bottom glow falls off so the lights
 * hang from the top of the sky. Bands ripple left/right and reset seamlessly.
 */
// scheme-mode: indexed — each curtain a distinct fgColor
export const auroraCurtainVeil: PatternGenerator = {
  name: 'aurora-curtain-veil',
  displayName: 'Aurora Curtain Veil',
  description: 'Vertical hanging sheets of aurora light that sway side to side and glow brightest near the top of the sky',
  paramDefs,

  animatable: {
    defaultDurationMs: 7000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const curtains = Math.round(getParam(options, paramDefs, 'curtains'));
    const sway = getParam(options, paramDefs, 'sway');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 7, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Vertical light bands drawn as soft glowing strips that sway horizontally.
    const slices = Math.max(40, Math.floor(80 * granularity));
    const bandW = (width / curtains) * 0.7;

    for (let cur = 0; cur < curtains; cur++) {
      const col = palette[cur % palette.length];
      const baseX = (cur + 0.5) * (width / curtains);
      const swayPx = Math.sin(phase + cur * 1.3) * width * sway;
      for (let s = 0; s < slices; s++) {
        const fy = s / slices;
        const y = fy * height;
        // Local horizontal warp varies down the curtain for a rippling sheet.
        const warp = Math.sin(phase * 1.5 + fy * 5 + cur) * bandW * 0.25;
        const x = baseX + swayPx + warp;
        // Brightest at top, fading toward the bottom of the curtain.
        const lum = (1 - fy) * (0.6 + 0.4 * Math.sin(phase * 2 + cur));
        const grad = ctx.createLinearGradient(x - bandW / 2, 0, x + bandW / 2, 0);
        grad.addColorStop(0, withAlpha(col, 0));
        grad.addColorStop(0.5, withAlpha(lighten(col, 0.25 * lum), 0.5 * lum));
        grad.addColorStop(1, withAlpha(col, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(x - bandW / 2, y, bandW, height / slices + 1);
      }
    }
  },
};
