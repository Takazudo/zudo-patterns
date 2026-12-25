import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pathWidth',
    label: 'Path Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'runCycles',
    label: 'Run Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * labyrinth-spark-run — a single continuous spiral labyrinth path drawn as one
 * winding groove from the rim to the centre, along which a bright spark races
 * inward (or outward), trailing a fading comet tail. The classic unicursal
 * labyrinth has exactly one path, so the spark traverses the whole figure.
 *
 * Motion: the spark's arc-length position advances an integer number of full
 * traversals over the 4s loop, re-entering at the start exactly at t=4s
 * (seamless). The head position is pre-offset (half the path) so t=0 already sits
 * mid-run. rand only seeds rotation and palette pick; the run is time-driven.
 */
// scheme-mode: indexed — the resting groove and the racing spark use distinct fgColors
export const labyrinthSparkRun: PatternGenerator = {
  name: 'labyrinth-spark-run',
  displayName: 'Labyrinth Spark Run',
  description: 'A bright spark races along the single winding groove of a spiral labyrinth, trailing a comet tail from rim to centre',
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
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const runCycles = Math.round(getParam(options, paramDefs, 'runCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const grooveColor = palette[0];
    const sparkColor = palette[palette.length > 1 ? 1 : 0];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    // Granularity scales the number of spiral turns (ring density).
    const turns = Math.max(2, Math.round(4 * granularity));
    const samples = Math.max(120, turns * 80);
    const startAngle = rand() * Math.PI * 2;

    // Build an Archimedean-spiral polyline from the rim inward.
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const radius = maxR * (1 - t) + 2;
      const ang = startAngle + t * turns * Math.PI * 2;
      pts.push({ x: cx + Math.cos(ang) * radius, y: cy + Math.sin(ang) * radius });
    }

    const lw = Math.max(2, (maxR / turns) * pathWidth);

    // Resting groove.
    ctx.strokeStyle = lerpColor(bg, grooveColor, 0.7);
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();

    // Cumulative arc length for placing the spark by distance.
    const seg: number[] = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      seg.push(total);
    }
    const pointAt = (dist: number) => {
      const d = ((dist % total) + total) % total;
      for (let i = 1; i < seg.length; i++) {
        if (d <= seg[i]) {
          const f = (d - seg[i - 1]) / (seg[i] - seg[i - 1] || 1);
          return {
            x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f,
            y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f,
          };
        }
      }
      return pts[pts.length - 1];
    };

    // Spark head races the whole groove; pre-offset half the path so t=0 is mid-run.
    const phase = loopPhase(options.timeSec, 4, runCycles);
    const head = (phase / (2 * Math.PI) + 0.5) * total;
    const tailLen = total * 0.16;
    const steps = 24;
    for (let s = steps; s >= 0; s--) {
      const back = (s / steps) * tailLen;
      const pt = pointAt(head - back);
      const fade = 1 - s / steps;
      ctx.fillStyle = lerpColor(grooveColor, sparkColor, fade);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, lw * (0.4 + 0.5 * fade), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
