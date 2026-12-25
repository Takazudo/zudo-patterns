import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'iterations',
    label: 'Koch Iterations',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'drawCycles',
    label: 'Draw-On Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * koch-snowflake-draw-on — the Koch snowflake outline being traced by a moving
 * pen-tip that races around the perimeter, leaving the curve drawn behind it.
 *
 * Motion: a normalized draw-progress sweeps 0→1 (an integer number of laps over
 * the 4s loop). Only the segments up to that progress are stroked, so the figure
 * appears to grow edge-by-edge; the loop closes when the last lap completes.
 */
// scheme-mode: indexed — drawn arc and pen-tip pull successive fgColors
export const kochSnowflakeDrawOn: PatternGenerator = {
  name: 'koch-snowflake-draw-on',
  displayName: 'Koch Snowflake Draw-On',
  description: 'The Koch snowflake outline traced edge-by-edge by a racing pen-tip that leaves the crystalline curve drawn behind it',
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
    const iterations = Math.round(getParam(options, paramDefs, 'iterations'));
    const drawCycles = Math.round(getParam(options, paramDefs, 'drawCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, drawCycles);
    // Static (no-time) render shows the FULL snowflake, not the t=0 frame (which
    // reveals only the first segment → a near-blank thumbnail). During animation,
    // progress sweeps 0→1 over each lap (sawtooth from the loop phase) as before.
    const progress = options.timeSec === undefined ? 1 : (phase / (2 * Math.PI)) % 1;

    // Granularity scales the snowflake radius (≥1 dimension honoured). Granularity
    // now seed-randomizes (pgen#3474) up to 5×; without a cap a large value scales the
    // whole snowflake past the canvas so every edge misses the frame → fully blank.
    // Clamp the framing zoom so the figure always intersects the canvas.
    const cx = width / 2;
    const cy = height / 2;
    const framedGranularity = Math.min(granularity, 1.6);
    const r = Math.min(width, height) * 0.42 * framedGranularity;

    // Build the three seed edges of the snowflake triangle.
    let pts: Array<[number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const a = (-Math.PI / 2) + (k * 2 * Math.PI) / 3;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    pts.push(pts[0]);

    for (let it = 0; it < iterations; it++) {
      const next: Array<[number, number]> = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[i + 1];
        const dx = (bx - ax) / 3;
        const dy = (by - ay) / 3;
        const p1: [number, number] = [ax + dx, ay + dy];
        const p2: [number, number] = [ax + 2 * dx, ay + 2 * dy];
        const ang = Math.atan2(dy, dx) - Math.PI / 3;
        const len = Math.hypot(dx, dy);
        const peak: [number, number] = [p1[0] + Math.cos(ang) * len, p1[1] + Math.sin(ang) * len];
        next.push([ax, ay], p1, peak, p2);
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }

    const totalSegs = pts.length - 1;
    const shown = Math.max(1, Math.floor(totalSegs * progress));
    ctx.lineWidth = 1;
    for (let i = 0; i < shown; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      ctx.strokeStyle = palette[(i >> 2) % palette.length];
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }

    // Pen-tip glows at the leading edge of the draw-on.
    const tip = pts[Math.min(shown, totalSegs)];
    ctx.fillStyle = palette[palette.length - 1];
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 1.8, 0, Math.PI * 2);
    ctx.fill();
  },
};
