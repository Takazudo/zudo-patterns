import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dots',
    label: 'Dot Grid',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'drawCycles',
    label: 'Draw Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * kolam-pulse — a South Indian kolam (pulli) dot lattice whose looping line is
 * continuously "drawn on": each curved arc around the dots grows from nothing to
 * full length and back over the loop, like a chalk line being traced and erased.
 *
 * Motion: the trace progress is driven by loopPhase so arc length pulses
 * 0 → full → 0 across the 4s loop (t=0 = empty dots, mid-loop = complete kolam).
 */
// scheme-mode: indexed — dots and arc strokes cycle through fgColors
export const kolamPulse: PatternGenerator = {
  name: 'kolam-pulse',
  displayName: 'Kolam Pulse',
  description: 'A pulli dot lattice whose looping chalk line is traced on and erased in a breathing draw-on cycle, echoing a kolam being laid at dawn',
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
    const drawCycles = Math.round(getParam(options, paramDefs, 'drawCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(dots * granularity));
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, drawCycles);
    // Trace progress: 0 → 1 → 0 over each draw cycle (triangle wave from cos).
    const progress = (1 - Math.cos(phase)) / 2;

    const dotR = Math.max(1, Math.min(cellW, cellH) * 0.08);
    ctx.lineWidth = Math.max(1, Math.min(cellW, cellH) * 0.1);
    ctx.lineCap = 'round';

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const color = palette[(gx + gy) % palette.length];

        // Four quarter-arcs looping between the dot and its neighbours; each
        // grows from start angle by `progress` of a half turn.
        const r = Math.min(cellW, cellH) * 0.5;
        for (let q = 0; q < 4; q++) {
          const base = q * (Math.PI / 2) + Math.PI / 4;
          ctx.strokeStyle = withAlpha(color, 0.25 + 0.75 * progress);
          ctx.beginPath();
          ctx.arc(cx, cy, r, base, base + (Math.PI / 2) * progress);
          ctx.stroke();
        }

        // Central dot fades up as the trace advances.
        ctx.fillStyle = withAlpha(palette[(gx + gy + 1) % palette.length], 0.4 + 0.6 * progress);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
