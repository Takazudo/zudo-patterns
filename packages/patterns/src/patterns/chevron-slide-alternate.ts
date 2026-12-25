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
 * chevron-slide-alternate — banded rows of chevrons where odd and even rows
 * slide horizontally in OPPOSITE directions, creating a counter-shear weave
 * (like interlocking gear teeth passing each other).
 *
 * Motion: each row's horizontal offset advances an integer number of chevron
 * pitches per loop, with sign flipping per row, so the rows shear past one
 * another and re-register at t=4s. Opposed horizontal slide — distinct from the
 * unison marching member.
 */
// scheme-mode: indexed — each row takes the next palette color
export const chevronSlideAlternate: PatternGenerator = {
  name: 'chevron-slide-alternate',
  displayName: 'Chevron Slide Alternate',
  description: 'Banded chevron rows where odd and even rows slide in opposite directions, shearing past each other like interlocking gear teeth',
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

    // Granularity scales chevron pitch (width of one V) and row height.
    const pitch = Math.max(12, Math.round(40 / granularity));
    const rowPitch = Math.max(12, Math.round(pitch * 0.55));

    const phase = loopPhase(options.timeSec, 4, slideCycles);
    const slide = (phase / (2 * Math.PI)) * pitch;

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const rows = Math.ceil(height / rowPitch) + 4;
    const cols = Math.ceil(width / pitch) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch;
      const dir = r % 2 === 0 ? 1 : -1;
      const offset = dir * slide;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let c = -2; c <= cols; c++) {
        const x0 = c * pitch + offset;
        ctx.moveTo(x0, baseY + rowPitch * 0.5);
        ctx.lineTo(x0 + pitch / 2, baseY);
        ctx.lineTo(x0 + pitch, baseY + rowPitch * 0.5);
      }
      ctx.stroke();
    }
  },
};
