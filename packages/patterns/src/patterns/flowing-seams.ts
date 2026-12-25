import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dashLen',
    label: 'Seam Dash',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * flowing-seams — a brick-style offset lattice whose mortar lines are dashed,
 * and the dashes flow continuously along the seams: horizontal seams stream
 * rightward while vertical seams stream downward, so the grout appears to be a
 * network of moving conveyor belts.
 *
 * Motion: lineDashOffset = −phase/2π · dashCycle on each axis; phase = one full
 * dash-cycle over 4s so the dash positions repeat at t=4s (seamless), while the
 * mid-loop frame has the dashes shifted a full dash-length (dash↔gap swap).
 */
// scheme-mode: indexed — horizontal seams use fg[0], vertical seams use fg[1]
export const flowingSeams: PatternGenerator = {
  name: 'flowing-seams',
  displayName: 'Flowing Seams',
  description: 'An offset brick lattice whose dashed mortar seams flow like conveyor belts — horizontal grout streams rightward and vertical grout streams downward in a continuous crawl',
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
    const dashLen = Math.round(getParam(options, paramDefs, 'dashLen'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const hColor = fgColors[0] ?? bg;
    const vColor = fgColors[1] ?? hColor;

    const cell = Math.max(12, 28 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const dashCycle = dashLen * 2;
    const flow = (phase / (Math.PI * 2)) * dashCycle;

    ctx.lineWidth = 2;
    ctx.setLineDash([dashLen, dashLen]);

    // Horizontal seams: dashes crawl rightward.
    ctx.strokeStyle = withAlpha(hColor, 0.9);
    ctx.lineDashOffset = -flow;
    ctx.beginPath();
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Vertical seams: dashes crawl downward (brick half-cell offset on odd rows
    // is approximated by phase-shifting the vertical dash start).
    ctx.strokeStyle = withAlpha(vColor, 0.9);
    ctx.lineDashOffset = -flow + dashLen;
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  },
};
