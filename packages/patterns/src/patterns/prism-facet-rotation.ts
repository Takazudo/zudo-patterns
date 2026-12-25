import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sides',
    label: 'Prism Sides',
    min: 5,
    max: 10,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Facet Rings',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * prism-facet-rotation — a single large crystal prism drawn as concentric
 * polygon facet rings that rotate slowly as one body, the wedge colours
 * shifting through the palette as the prism turns to the light.
 *
 * Motion: the whole facet stack rotates one full turn over the 4s loop (so
 * t=0 ≡ t=4s) while each wedge's palette index advances with the rotation —
 * a slow, continuous facet rotation rather than a twinkle.
 */
// scheme-mode: indexed — each angular wedge picks a fgColor that advances as the prism rotates
export const prismFacetRotation: PatternGenerator = {
  name: 'prism-facet-rotation',
  displayName: 'Prism Facet Rotation',
  description: 'A faceted crystal prism of concentric polygon rings turning slowly as one body, wedge colours shifting through the palette as it rotates',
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
    const sides = Math.round(getParam(options, paramDefs, 'sides'));
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the prism's overall radius.
    const maxR = Math.hypot(width, height) * 0.6 * granularity;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, 1);
    const cx = width / 2;
    const cy = height / 2;

    // Draw from the outer ring inward so inner facets sit on top.
    for (let ring = rings; ring >= 1; ring--) {
      const rOuter = (ring / rings) * maxR;
      const rInner = ((ring - 1) / rings) * maxR;
      for (let s = 0; s < sides; s++) {
        const a0 = (s / sides) * Math.PI * 2 + phase;
        const a1 = ((s + 1) / sides) * Math.PI * 2 + phase;
        // Palette index advances with both ring and rotation phase.
        const idx = Math.floor(s + ring + phase / (Math.PI * 2) * sides);
        const base = palette[((idx % palette.length) + palette.length) % palette.length];
        const shade = lerpColor(base, '#ffffff', (ring / rings) * 0.4);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * rInner, cy + Math.sin(a0) * rInner);
        ctx.lineTo(cx + Math.cos(a0) * rOuter, cy + Math.sin(a0) * rOuter);
        ctx.lineTo(cx + Math.cos(a1) * rOuter, cy + Math.sin(a1) * rOuter);
        ctx.lineTo(cx + Math.cos(a1) * rInner, cy + Math.sin(a1) * rInner);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
