import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arrowSize',
    label: 'Arrowhead Size',
    min: 10,
    max: 36,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'advanceCycles',
    label: 'Advance Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * arrowhead-row-advance — rows of solid filled arrowhead (triangle) glyphs that
 * advance horizontally, each row marching in the direction its arrows point.
 *
 * Motion: the per-row horizontal offset advances by an integer number of arrow
 * pitches over the 4s loop so the glyph lattice re-registers seamlessly. Even
 * and odd rows point in OPPOSITE directions and advance OPPOSITE ways, giving a
 * counter-marching look distinct from arrowhead-march's uniform single march.
 */
// scheme-mode: indexed — each arrow row picks a palette color by its row index
export const arrowheadRowAdvance: PatternGenerator = {
  name: 'arrowhead-row-advance',
  displayName: 'Arrowhead Row Advance',
  description: 'Rows of filled arrowhead glyphs marching horizontally, adjacent rows advancing in opposite directions like interlocking gears',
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
    const arrowSize = Math.round(getParam(options, paramDefs, 'arrowSize'));
    const advanceCycles = Math.round(getParam(options, paramDefs, 'advanceCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales arrow pitch: higher = smaller, denser arrows.
    const pitch = Math.max(arrowSize * 0.8, Math.round((arrowSize * 1.6) / granularity));
    const rowPitch = arrowSize * 1.2;

    const phase = loopPhase(options.timeSec, 4, advanceCycles);
    const advanceX = (phase / (2 * Math.PI)) * pitch;

    const rows = Math.ceil(height / rowPitch) + 4;
    const cols = Math.ceil(width / pitch) + 4;
    const half = arrowSize / 2;
    for (let r = -2; r < rows; r++) {
      const cy = r * rowPitch;
      const dir = r % 2 === 0 ? 1 : -1; // even rows point/march right, odd left
      ctx.fillStyle = palette[((r % palette.length) + palette.length) % palette.length];
      for (let c = -2; c < cols; c++) {
        const cx = c * pitch + dir * advanceX;
        ctx.beginPath();
        // Arrowhead pointing in `dir`: tip ahead, two tail corners behind.
        ctx.moveTo(cx + dir * half, cy);
        ctx.lineTo(cx - dir * half, cy - half);
        ctx.lineTo(cx - dir * half, cy + half);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
