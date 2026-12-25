import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 18,
    max: 90,
    step: 2,
    defaultValue: 38,
  },
  {
    type: 'slider',
    key: 'nodeSize',
    label: 'Node Size',
    min: 2,
    max: 9,
    step: 0.5,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * node-pulse-grid — a faint lattice whose intersection dots pulse in size and
 * brightness. A diagonal wave runs across the grid so each node swells slightly
 * out of phase with its neighbours, like blinking lights on a board.
 *
 * Motion: a per-node phase offset (proportional to col+row) plus the global loop
 * phase drives a sine; the whole wave advances an integer number of cycles over
 * the loop, so it is seamless.
 */
// scheme-mode: indexed — grid lines + nodes drawn from fgColors
export const nodePulseGrid: PatternGenerator = {
  name: 'node-pulse-grid',
  displayName: 'Node Pulse Grid',
  description: 'A faint lattice whose intersection dots swell and brighten in a diagonal ripple, like blinking pins on a circuit board',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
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
    const nodeSize = getParam(options, paramDefs, 'nodeSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const lineColor = palette[0];
    const nodeColor = palette[palette.length > 1 ? 1 : 0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, 1);

    // Faint static lattice underneath.
    ctx.strokeStyle = withAlpha(lineColor, 0.25);
    ctx.lineWidth = 1;
    for (let c = -2; c < cols - 2; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Pulsing intersection nodes.
    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      for (let c = -2; c < cols - 2; c++) {
        const x = c * cell + ox;
        const wave = Math.sin(phase + (c + r) * 0.7);
        const t = (wave + 1) / 2;
        const radius = nodeSize * (0.4 + 0.6 * t);
        ctx.fillStyle = withAlpha(nodeColor, 0.3 + 0.7 * t);
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
