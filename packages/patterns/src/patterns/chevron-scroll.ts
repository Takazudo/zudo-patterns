import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'thickness',
    label: 'Stroke Thickness',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * chevron-scroll — horizontal rows of V-shaped chevron strokes that scroll
 * continuously upward, so the whole stack appears to flow off the top edge.
 *
 * Motion: the vertical offset advances by an integer number of full row pitches
 * over the 4s loop, so t=0 and t=4s land on the same lattice position (seamless).
 */
// scheme-mode: indexed — each chevron row picks a palette color by its row index
export const chevronScroll: PatternGenerator = {
  name: 'chevron-scroll',
  displayName: 'Chevron Scroll',
  description: 'Stacked rows of V-shaped chevrons that scroll steadily upward, conveyor-belt style, flowing off the top edge',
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
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales row pitch: higher granularity = more, tighter rows.
    const rowPitch = Math.max(8, Math.round(28 / granularity));
    const cols = Math.max(2, Math.round((width / rowPitch) * 1.2));
    const colWidth = width / cols;

    // loopPhase gives 0..2π·cycles; map back to a scroll distance of an integer
    // number of row pitches so the lattice repeats seamlessly.
    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const scrollY = (phase / (2 * Math.PI)) * rowPitch;

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const rows = Math.ceil(height / rowPitch) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch - scrollY;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const x = c * colWidth;
        const apex = c % 2 === 0 ? baseY : baseY + rowPitch * 0.6;
        if (c === 0) ctx.moveTo(x, apex);
        else ctx.lineTo(x, apex);
      }
      ctx.stroke();
    }
  },
};
