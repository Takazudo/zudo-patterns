import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pathWidth',
    label: 'Path Width',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * path-pulse-travel — a set of serpentine boustrophedon paths (snaking left,
 * down, right, down) along which bright pulses travel like signals down wires.
 * Each row of the snake lights up in sequence as a pulse rides the full path.
 *
 * Motion: each pulse's position along its path advances an integer number of
 * full traversals over the 4s loop, so it re-enters at the start exactly at
 * t=4s (seamless). rand only seeds each lane's static phase offset; pulse travel
 * is time-driven.
 */
// scheme-mode: indexed — the resting path and the travelling pulse use two fgColors
export const pathPulseTravel: PatternGenerator = {
  name: 'path-pulse-travel',
  displayName: 'Path Pulse Travel',
  description: 'Serpentine snaking paths with bright pulses travelling along them like signals racing down a wire',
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
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const pulseColor = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales the number of snaking lanes (rows of the serpentine).
    const lanes = Math.max(3, Math.round(8 * granularity));
    const rowH = height / lanes;
    const lw = rowH * pathWidth;

    // Build the serpentine polyline left/right alternating per row.
    const pts: { x: number; y: number }[] = [];
    const inset = rowH * 0.5;
    for (let i = 0; i <= lanes; i++) {
      const y = Math.min(height - 1, i * rowH + inset);
      const leftFirst = i % 2 === 0;
      if (leftFirst) {
        pts.push({ x: inset, y });
        pts.push({ x: width - inset, y });
      } else {
        pts.push({ x: width - inset, y });
        pts.push({ x: inset, y });
      }
    }

    // Resting path.
    ctx.strokeStyle = restColor;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();

    // Cumulative arc length for placing pulses by distance.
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
          const t = (d - seg[i - 1]) / (seg[i] - seg[i - 1] || 1);
          return {
            x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
            y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
          };
        }
      }
      return pts[pts.length - 1];
    };

    // Pulses traverse the whole path an integer number of times per loop.
    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const head = (phase / (2 * Math.PI)) * total;

    // A few pulses spaced around the path; structural rand only fixes the count's
    // starting offsets (not advanced for motion).
    const pulseCount = 3 + Math.floor(rand() * 3);
    const pulseLen = total * 0.12;
    for (let p = 0; p < pulseCount; p++) {
      const offset = (p / pulseCount) * total + rand() * rowH;
      // Sample the comet body so the pulse fades behind its bright head.
      const steps = 14;
      for (let s = 0; s < steps; s++) {
        const back = (s / steps) * pulseLen;
        const pt = pointAt(head + offset - back);
        const fade = 1 - s / steps;
        ctx.fillStyle = lerpColor(restColor, pulseColor, fade);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, lw * (0.45 + 0.35 * fade), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
