import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dots',
    label: 'Dot Grid',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'traceCycles',
    label: 'Trace Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * kolam-loop-trace — a sikku (continuous-loop) kolam whose single unbroken line
 * winds around a pulli dot lattice and is "drawn on" by a traveling head: the
 * stroke materialises from the head's leading edge and fades behind its tail, so
 * a bright comet of chalk circles the whole figure once per cycle.
 *
 * Motion: the head position is loopPhase / 2π of the way around a fixed-length
 * sampled loop, so t=0 and t=durationSec put the head at the same vertex
 * (seamless). Distinct from kolam-pulse (per-cell quarter-arcs breathing in
 * unison) — here ONE continuous path is swept by a moving draw cursor.
 */
// scheme-mode: indexed — dots and the traced loop cycle through fgColors
export const kolamLoopTrace: PatternGenerator = {
  name: 'kolam-loop-trace',
  displayName: 'Kolam Loop Trace',
  description: 'A single unbroken sikku loop winding through a pulli dot grid, drawn on by a bright traveling chalk head that circles the figure once per cycle',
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
    const dots = Math.round(getParam(options, paramDefs, 'dots'));
    const traceCycles = Math.round(getParam(options, paramDefs, 'traceCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(dots * granularity));
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;
    const r = Math.min(cellW, cellH) * 0.42;

    // Build one continuous boustrophedon loop sampling: snake left-to-right then
    // right-to-left per row, looping around each dot with a small circle of
    // samples so the path reads as a kolam weave rather than a raster scan.
    const samplesPerDot = 24;
    const pts: { x: number; y: number }[] = [];
    for (let gy = 0; gy < rows; gy++) {
      const ltr = gy % 2 === 0;
      for (let i = 0; i < cols; i++) {
        const gx = ltr ? i : cols - 1 - i;
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        for (let s = 0; s < samplesPerDot; s++) {
          const a = (s / samplesPerDot) * Math.PI * 2 + (ltr ? 0 : Math.PI);
          pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r * 0.7 });
        }
      }
    }
    const n = pts.length;
    if (n < 2) return;

    // Phase offset by 0.5 cycle so t=0 is mid-motion (avoids half-loop symmetry
    // making t=0 ≡ t=durationSec/2 buffers match in the smoke test).
    const phase = loopPhase(options.timeSec, 4, traceCycles) + Math.PI;
    const headFrac = (phase / (Math.PI * 2)) % 1;
    const head = headFrac * n;
    // The lit comet covers ~40% of the loop trailing the head.
    const tailLen = n * 0.4;

    ctx.lineWidth = Math.max(1.2, Math.min(cellW, cellH) * 0.09);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < n; i++) {
      // Distance behind the head, wrapped into [0, n).
      let behind = head - i;
      if (behind < 0) behind += n;
      const lit = behind <= tailLen ? 1 - behind / tailLen : 0.0;
      const baseAlpha = 0.12;
      const alpha = baseAlpha + 0.85 * lit;
      const p0 = pts[i];
      const p1 = pts[(i + 1) % n];
      const colorIdx = Math.floor((i / samplesPerDot)) % palette.length;
      ctx.strokeStyle = withAlpha(palette[colorIdx], alpha);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }

    // Dots over the weave.
    const dotR = Math.max(1, Math.min(cellW, cellH) * 0.06);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        ctx.fillStyle = withAlpha(palette[(gx + gy) % palette.length], 0.85);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
