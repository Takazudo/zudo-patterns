import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Channel Width',
    min: 0.06,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * truchet-current-flow — a Truchet quarter-arc tiling read as a network of
 * channels, with a dashed "current" continuously sliding along every arc so the
 * whole tangle reads like fluid coursing through connected pipes.
 *
 * Motion: a marching-ants dash offset advances by an integer number of dash
 * periods over the 4s loop (frame 0 ≡ frame at t=4s), so the current streams
 * endlessly without a visible seam. rand only fixes each tile's static
 * orientation; the flow itself is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — channel base and current dashes pull distinct fgColors
export const truchetCurrentFlow: PatternGenerator = {
  name: 'truchet-current-flow',
  displayName: 'Truchet Current Flow',
  description: 'Quarter-arc Truchet channels with a marching dashed current sliding endlessly along every connected pipe',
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

    const { width, height, rand } = options;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const channel = palette[0];
    const current = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales tile count: higher granularity → more, smaller tiles.
    const cols = Math.max(2, Math.round(6 * granularity));
    const tile = width / cols;
    const rows = Math.ceil(height / tile) + 4;

    // Dash offset marches one full dash period per flow cycle over the loop.
    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const dash = tile * 0.5;
    const dashOffset = (phase / (2 * Math.PI)) * dash * 2;

    const lw = tile * lineWidth;

    // Per-tile static orientation (structural rand only — never advanced for motion).
    const orient: boolean[] = [];
    for (let i = 0; i < cols * rows; i++) orient.push(rand() < 0.5);

    ctx.lineCap = 'round';

    const drawArcs = (color: string, useDash: boolean, lineScale: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw * lineScale;
      ctx.setLineDash(useDash ? [dash, dash] : []);
      ctx.lineDashOffset = useDash ? -dashOffset : 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols + 4; col++) {
          const x = col * tile;
          const y = row * tile;
          const r = tile / 2;
          ctx.beginPath();
          if (orient[(row % rows) * cols + (col % cols)]) {
            ctx.arc(x, y, r, 0, Math.PI / 2);
            ctx.moveTo(x + tile, y + tile);
            ctx.arc(x + tile, y + tile, r, Math.PI, Math.PI * 1.5);
          } else {
            ctx.arc(x + tile, y, r, Math.PI / 2, Math.PI);
            ctx.moveTo(x, y + tile);
            ctx.arc(x, y + tile, r, Math.PI * 1.5, Math.PI * 2);
          }
          ctx.stroke();
        }
      }
    };

    drawArcs(channel, false, 1);
    drawArcs(current, true, 0.55);
    ctx.setLineDash([]);
  },
};
