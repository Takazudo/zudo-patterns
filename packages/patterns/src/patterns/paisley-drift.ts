import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Motif Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/** Draw one boteh (paisley) teardrop with its curled tail at (cx, cy). */
function drawBoteh(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy + s);
  ctx.bezierCurveTo(cx - s * 0.9, cy + s * 0.6, cx - s * 0.8, cy - s * 0.4, cx, cy - s);
  ctx.bezierCurveTo(cx + s * 0.6, cy - s * 1.3, cx + s * 1.1, cy - s * 0.2, cx + s * 0.4, cy + s * 0.3);
  ctx.bezierCurveTo(cx + s * 0.1, cy + s * 0.55, cx + s * 0.2, cy + s * 0.85, cx, cy + s);
  ctx.closePath();
  ctx.fill();
}

/**
 * paisley-drift — rows of boteh (paisley) teardrops that drift horizontally and
 * sway like motifs printed on a banner caught in a slow breeze. Alternate rows
 * drift in opposite directions, producing a woven, counter-scrolling field.
 *
 * Motion: horizontal offset and a gentle vertical sway are both driven by
 * loopPhase; the offset advances exactly one full motif width per loop so the
 * tiling re-aligns seamlessly at t=4s.
 */
// scheme-mode: indexed — each motif row picks a different fgColor
export const paisleyDrift: PatternGenerator = {
  name: 'paisley-drift',
  displayName: 'Paisley Drift',
  description: 'Rows of boteh teardrops that scroll and sway in alternating directions like paisley motifs gliding across a slow-moving textile banner',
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
    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(columns * granularity));
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;
    const s = Math.min(cellW, cellH) * 0.32;

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const drift = (phase / (Math.PI * 2)) * cellW; // one cell width per cycle

    for (let r = 0; r < rows; r++) {
      const dir = r % 2 === 0 ? 1 : -1;
      const sway = Math.sin(phase + r * 0.7) * cellH * 0.12;
      // +4 extra columns so wrap-around drift never reveals a bare edge.
      for (let c = -2; c < cols + 4; c++) {
        let x = c * cellW + dir * drift;
        x = ((x % (width + cellW)) + width + cellW) % (width + cellW) - cellW;
        const y = (r + 0.5) * cellH + sway;
        drawBoteh(ctx, x + cellW * 0.5, y, s, palette[wrapIndex(r + c, palette.length)]);
      }
    }
  },
};
