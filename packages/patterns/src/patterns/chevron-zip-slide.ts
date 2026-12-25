import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'thickness',
    label: 'Stroke Thickness',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'slideCycles',
    label: 'Slide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * chevron-zip-slide — rows of chevron strokes where alternating rows slide in
 * OPPOSITE horizontal directions, so adjacent rows shear past each other and the
 * apexes mesh and un-mesh like the teeth of a closing zipper.
 *
 * Motion: the horizontal offset advances an integer number of apex spans over 4s
 * (seamless); even rows slide right by +offset, odd rows slide left by −offset.
 * Distinct from chevron-slide-alternate by the counter-shearing pair of rows
 * producing a zipper interlock rather than a uniform alternating slide.
 */
// scheme-mode: indexed — each chevron row picks a palette color by its row index
export const chevronZipSlide: PatternGenerator = {
  name: 'chevron-zip-slide',
  displayName: 'Chevron Zip Slide',
  description: 'Chevron rows shearing past each other in opposite directions, apexes meshing and parting like the teeth of a zipper',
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
    const thickness = Math.round(getParam(options, paramDefs, 'thickness'));
    const slideCycles = Math.round(getParam(options, paramDefs, 'slideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the apex span: higher = narrower Vs (more apexes).
    const apexSpan = Math.max(16, Math.round(56 / granularity));
    const rowPitch = apexSpan * 0.6;
    const peak = apexSpan * 0.55;

    const phase = loopPhase(options.timeSec, 4, slideCycles);
    const slideX = (phase / (2 * Math.PI)) * apexSpan;

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const rows = Math.ceil(height / rowPitch) + 4;
    const cols = Math.ceil(width / apexSpan) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch;
      const dir = r % 2 === 0 ? 1 : -1;
      const offX = dir * slideX;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let c = -2; c <= cols; c++) {
        const x = c * apexSpan + offX;
        const apex = c % 2 === 0 ? baseY : baseY + peak;
        if (c === -2) ctx.moveTo(x, apex);
        else ctx.lineTo(x, apex);
      }
      ctx.stroke();
    }
  },
};
