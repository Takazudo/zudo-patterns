import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * knit-stitch-march — a field of V-shaped stockinette knit stitches, drawn as
 * chevron strokes on a grid, where a horizontal wave of brightness marches up
 * the rows: each course of stitches lights and dims in turn, as if a new row is
 * being knitted onto the piece over and over.
 *
 * Motion: the highlighted course is selected by a phase that advances an integer
 * number of full sweeps over the 4s loop, so the lit row returns to its start at
 * t=4s (seamless). The stitch geometry is static; rand only shuffles the palette.
 * The marching highlight is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — stitches alternate two fgColors per course; the marching course lerps toward bg
export const knitStitchMarch: PatternGenerator = {
  name: 'knit-stitch-march',
  displayName: 'Knit Stitch March',
  description: 'A field of V-shaped stockinette stitches where a wave of brightness marches up the courses, lighting each new row as if it were being freshly knitted on',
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
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the stitch count.
    const cols = Math.max(4, Math.round(10 * granularity));
    const sw = width / cols;
    const rows = Math.max(4, Math.round(12 * granularity)) + 4;
    const sh = height / Math.max(4, Math.round(12 * granularity));

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const marchPos = ((phase / (2 * Math.PI)) % 1) * rows;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = 0; row < rows; row++) {
      const courseColor = palette[row % palette.length];
      // Distance from this course to the marching highlight, wrapped.
      let d = Math.abs(row - marchPos);
      d = Math.min(d, rows - d);
      const glow = Math.max(0, 1 - d / 2.5);
      const stroke = glow > 0 ? lerpColor(courseColor, bg, 0.6 * glow) : courseColor;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = sw * 0.28;
      for (let col = 0; col < cols + 4; col++) {
        const cx = col * sw;
        const cy = row * sh;
        // Knit "V": two strokes meeting at the bottom of the stitch.
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + sw / 2, cy + sh * 0.85);
        ctx.lineTo(cx + sw, cy);
        ctx.stroke();
      }
    }
  },
};
