import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Meander Rows',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Key Stroke',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * meander-march — a horizontal band of Greek-key (meander) fretwork whose entire
 * stamped key motif slides sideways by an integer number of unit cells over the
 * 4s loop, so the labyrinthine border appears to march continuously across the
 * canvas while staying perfectly seamless at the loop boundary.
 */
// scheme-mode: indexed — each meander row picks a distinct fgColor stroke
export const meanderMarch: PatternGenerator = {
  name: 'meander-march',
  displayName: 'Meander March',
  description:
    'A Greek-key fret border whose interlocking right-angle keys travel sideways cell by cell, making the antique meander march endlessly across the frame.',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(6, (height / rows) * (1 / granularity));
    // Cells march left→right by one full cell over each cycle of the loop.
    const shift = (phase / (Math.PI * 2)) * cell;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    for (let r = 0; r < rows + 4; r++) {
      const y0 = r * cell;
      if (y0 > height) break;
      ctx.strokeStyle = palette[r % palette.length];
      // Tile +4 extra cells so the marching offset never reveals a gap.
      const cols = Math.ceil(width / cell) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * cell - shift;
        const u = cell * 0.22;
        ctx.beginPath();
        // A single Greek-key glyph: nested right-angle hook.
        ctx.moveTo(x + u, y0 + cell - u);
        ctx.lineTo(x + u, y0 + u);
        ctx.lineTo(x + cell - u, y0 + u);
        ctx.lineTo(x + cell - u, y0 + cell - u * 2.4);
        ctx.lineTo(x + u * 2.4, y0 + cell - u * 2.4);
        ctx.lineTo(x + u * 2.4, y0 + u * 2.4);
        ctx.stroke();
      }
    }
  },
};
