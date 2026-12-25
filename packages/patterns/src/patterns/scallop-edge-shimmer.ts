import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiers',
    label: 'Edge Tiers',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'scallopsPerTier',
    label: 'Scallops per Tier',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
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
 * scallop-edge-shimmer — stacked scalloped border tiers (like layered lace
 * trim) along which a bright highlight glides scallop by scallop, so the wavy
 * edge sparkles in a wave that runs across the canvas and back.
 *
 * Motion: the highlight position is a travelling cosine keyed to each scallop's
 * x-centre and `phase` (integer cycles over 4s) — the scalloped geometry is
 * static, only the lighten amount per scallop animates. rand fixes tier colours.
 */
// scheme-mode: indexed — edge tiers cycle through fgColors, shimmer lightens
export const scallopEdgeShimmer: PatternGenerator = {
  name: 'scallop-edge-shimmer',
  displayName: 'Scallop Edge Shimmer',
  description: 'Stacked scalloped lace-trim tiers along which a bright highlight glides scallop by scallop, making the wavy edge sparkle in a travelling wave',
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
    const tiers = Math.round(getParam(options, paramDefs, 'tiers'));
    const scallopsPerTier = Math.round(getParam(options, paramDefs, 'scallopsPerTier'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (smaller) scallops along each tier.
    const perTier = Math.max(2, Math.round(scallopsPerTier * granularity));
    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const tierH = height / tiers;
    const scW = width / perTier;
    const radius = scW * 0.55;

    // Back tier first so nearer tiers overlap onto it.
    for (let t = tiers + 3; t >= 0; t--) {
      const baseColor = palette[t % palette.length];
      // Top straight band of the tier filling down to the scalloped edge.
      const edgeY = (t + 1) * tierH;
      const offsetX = t % 2 === 0 ? 0 : scW / 2;

      for (let s = -1; s <= perTier; s++) {
        const cx = s * scW + offsetX + scW / 2;
        // Travelling shimmer: brightest where the wave front is right now.
        const lit = 0.5 + 0.5 * Math.cos((cx / width) * Math.PI * 2 - phase + t * 0.5);
        ctx.fillStyle = lerpColor(baseColor, '#ffffff', lit * 0.4);
        ctx.beginPath();
        ctx.rect(cx - scW / 2, edgeY - tierH, scW, tierH);
        ctx.fill();
        // Carve the scalloped lower edge as a bg semicircle bite.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, edgeY, radius, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
