import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotMax',
    label: 'Node Size',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * pulsing-intersections — a thin square grid where the dots sitting on every
 * line crossing swell and shrink, the pulse rippling outward from the canvas
 * center so nodes nearer the middle fire first and the wave of swelling
 * spreads to the edges.
 *
 * Motion: each node's radius = f(sin(phase − dist·k)); phase completes one cycle
 * over 4s so the node sizes at t=0 match t=4s exactly (seamless), while the
 * mid-loop frame inverts the radial wave so it visibly differs.
 */
// scheme-mode: indexed — grid lines use fg[0], pulsing nodes use fg[1]
export const pulsingIntersections: PatternGenerator = {
  name: 'pulsing-intersections',
  displayName: 'Pulsing Intersections',
  description: 'A thin square grid whose line-crossing nodes throb in size, the pulse radiating outward from the center so middle nodes swell before the edges in a spreading ripple',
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
    const dotMax = Math.round(getParam(options, paramDefs, 'dotMax'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const lineColor = fgColors[0] ?? bg;
    const nodeColor = fgColors[1] ?? lineColor;

    const cell = Math.max(10, 26 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.hypot(width, height) / 2;

    ctx.lineWidth = 1;
    ctx.strokeStyle = withAlpha(lineColor, 0.3);
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    ctx.fillStyle = nodeColor;
    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        const dist = Math.hypot(x - cx, y - cy) / maxDist;
        const s = (Math.sin(phase - dist * Math.PI * 3) + 1) / 2;
        const radius = 0.6 + s * dotMax;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
