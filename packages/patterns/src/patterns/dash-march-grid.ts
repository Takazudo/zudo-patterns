import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 18,
    max: 100,
    step: 2,
    defaultValue: 44,
  },
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * dash-march-grid — a dashed graph-paper grid where the dashes crawl ("marching
 * ants"). Vertical lines march downward and horizontals march rightward, the
 * dash offset advancing exactly one full dash period over the loop so it ties.
 *
 * Motion: ctx.lineDashOffset is driven by the loop phase by an integer number of
 * full dash periods, making the march seamless.
 */
// scheme-mode: indexed — vertical/horizontal dash colors from fgColors
export const dashMarchGrid: PatternGenerator = {
  name: 'dash-march-grid',
  displayName: 'Dash March Grid',
  description: 'A dashed grid whose dashes crawl like marching ants — verticals creeping down, horizontals creeping across',
  paramDefs,

  animatable: {
    defaultDurationMs: 2500,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const vColor = palette[0];
    const hColor = palette[palette.length > 1 ? 1 : 0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Full dash period is dash + gap; advance the offset exactly one period.
    const period = dashLength * 2;
    const offset = (loopPhase(options.timeSec, 2.5, 1) / (Math.PI * 2)) * period;

    ctx.lineWidth = 1.5;
    ctx.setLineDash([dashLength, dashLength]);

    // Vertical lines march downward (positive offset shifts dashes "back",
    // negate so the visible motion reads as downward).
    ctx.strokeStyle = vColor;
    ctx.lineDashOffset = -offset;
    for (let c = -2; c < cols - 2; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Horizontal lines march rightward.
    ctx.strokeStyle = hColor;
    ctx.lineDashOffset = -offset;
    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  },
};
