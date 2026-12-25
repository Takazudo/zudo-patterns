import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Twisting Ribbons',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'twistCycles',
    label: 'Twist Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * twisting-ribbon-ripple-wave — horizontal flat ribbons that twist about their
 * own length; a ripple of twist travels down each ribbon, exposing alternating
 * light (face) and dark (edge) facets as the band rolls over.
 *
 * Motion: the twist ripple advances by an integer number of cycles over the 4s
 * loop (seamless). A phase offset places the still frame mid-ripple.
 */
// scheme-mode: indexed — each ribbon takes a distinct fgColors entry; its edge is a darkened shade
export const twistingRibbonRippleWave: PatternGenerator = {
  name: 'twisting-ribbon-ripple-wave',
  displayName: 'Twisting Ribbon Ripple Wave',
  description: 'Flat ribbons that twist along their length as a wave of rotation ripples down each band, flashing light faces and dark edges',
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
    const ribbons = Math.round(getParam(options, paramDefs, 'ribbons'));
    const twistCycles = Math.round(getParam(options, paramDefs, 'twistCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset places the still frame mid-ripple.
    const phase = loopPhase(options.timeSec, 4, twistCycles) + Math.PI * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bandH = height / ribbons;
    const segs = Math.max(20, Math.floor(40 * granularity));
    const segW = width / segs;

    for (let r = 0; r < ribbons; r++) {
      const yMid = (r + 0.5) * bandH;
      const face = palette[r % palette.length];
      const edge = lerpColor(face, '#000000', 0.45);

      for (let i = 0; i < segs; i++) {
        const u = i / segs;
        // Twist angle ripples down the ribbon length.
        const twist = Math.sin(u * Math.PI * 2 * twistCycles - phase + r * 0.6);
        // |twist| near 1 => face shows wide & bright; near 0 => edge-on, thin & dark.
        const halfH = bandH * 0.45 * Math.abs(twist);
        const facing = twist >= 0;
        const x0 = i * segW;
        const shade = 0.5 + 0.5 * twist;
        ctx.fillStyle = facing
          ? lerpColor(face, '#ffffff', shade * 0.5)
          : lerpColor(edge, '#ffffff', shade * 0.2);
        ctx.fillRect(x0, yMid - halfH, segW + 1, halfH * 2 + 1);
      }
    }
  },
};
