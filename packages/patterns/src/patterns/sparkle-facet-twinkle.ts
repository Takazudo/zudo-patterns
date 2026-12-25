import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'facets',
    label: 'Facet Grid',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * sparkle-facet-twinkle — a tight grid of diamond facets that pop with a
 * specular sparkle in a staggered sequence, like light catching a gem cluster.
 *
 * Motion: each facet's sparkle uses a sine of the loop phase offset by its
 * grid position, so highlights ripple through the field; integer cycles keep
 * t=0 ≡ t=4s. Facet base colours are static fgColors; only the spark moves.
 */
// scheme-mode: indexed — each diamond is a fixed fgColor with a moving white specular sparkle overlay
export const sparkleFacetTwinkle: PatternGenerator = {
  name: 'sparkle-facet-twinkle',
  displayName: 'Sparkle Facet Twinkle',
  description: 'A close diamond-facet grid where specular sparkles pop in a staggered wave, like scattered light catching a gem cluster',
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
    const facets = Math.round(getParam(options, paramDefs, 'facets'));
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the facet grid density.
    const cols = Math.max(2, Math.round(facets * granularity));
    const rows = cols;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const cw = width / cols;
    const ch = height / rows;
    const hw = cw / 2;
    const hh = ch / 2;

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cx = c * cw + hw;
        const cy = r * ch + hh;
        const base = palette[(r * (cols + 4) + c) % palette.length];
        // Staggered spark: sine of phase offset by the facet's position.
        const stagger = (c * 1.7 + r * 2.3);
        const spark = Math.max(0, Math.sin(phase + stagger));
        ctx.fillStyle = lerpColor(lerpColor(base, '#000000', 0.2), '#ffffff', spark * spark);
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
