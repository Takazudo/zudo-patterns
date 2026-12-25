import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waleWidth',
    label: 'Wale Width',
    min: 0.4,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * corduroy-wale-shimmer — corduroy's raised vertical ribs (wales), each drawn as
 * a rounded pile cord with a soft tubular highlight down its crown. A specular
 * shimmer band sweeps horizontally across the ribs so the velvety pile catches
 * the light wale by wale, the way corduroy flashes as you run a hand across it.
 *
 * Motion: the shimmer band's horizontal position advances an integer number of
 * full traversals over the 4s loop, so the sweep wraps seamlessly (t=0 ≡ t=4s).
 * The wale layout is static; rand only shuffles the palette. The shimmer is
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — each wale takes an fgColor; the tubular crown and gliding shimmer lerp toward bg
export const corduroyWaleShimmer: PatternGenerator = {
  name: 'corduroy-wale-shimmer',
  displayName: 'Corduroy Wale Shimmer',
  description: 'Corduroy raised vertical ribs with tubular pile highlights, lit by a specular band sweeping across them so the velvety wales flash one by one like a hand brushing the cloth',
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
    const waleWidth = getParam(options, paramDefs, 'waleWidth');
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the number of wales and the vertical sample resolution.
    const wales = Math.max(6, Math.round(18 * granularity));
    const ww = width / wales;
    const rows = Math.max(24, Math.round(64 * granularity));
    const rh = height / rows;

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const shimmerX = ((phase / (2 * Math.PI)) % 1) * width;
    const shimmerW = width * 0.25;

    for (let w = 0; w < wales; w++) {
      const cord = palette[w % palette.length];
      const cordCenter = (w + 0.5) * ww;
      for (let r = 0; r < rows + 2; r++) {
        const y = r * rh;
        const x = w * ww;
        // Tubular cross-section: bright crown at the wale centre, dark valleys at
        // the seams between cords.
        const u = ((x + ww * 0.5) - cordCenter) / (ww * waleWidth);
        const tube = Math.max(0, 1 - u * u);
        let c = lerpColor(bg, cord, 0.35 + 0.65 * tube);
        // Horizontal specular shimmer sweeping across the wales.
        let d = Math.abs(cordCenter - shimmerX);
        d = Math.min(d, width - d);
        const glow = Math.max(0, 1 - d / shimmerW);
        if (glow > 0) c = lerpColor(c, bg, 0.6 * glow * glow * tube);
        ctx.fillStyle = c;
        ctx.fillRect(x, y, ww + 0.5, rh + 0.5);
      }
    }
  },
};
