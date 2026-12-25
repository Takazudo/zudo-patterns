import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Weave Cells',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * crossing-pulse-weave — a square over-under woven lattice of horizontal and
 * vertical bands; each crossing point swells with a brightness pulse that
 * radiates outward from the center as a circular wave.
 *
 * Motion: the pulse wave's radius advances by an integer number of cycles over
 * the 4s loop (seamless). A phase offset puts the still frame mid-pulse.
 */
// scheme-mode: indexed — warp and weft bands take two distinct fgColors entries
export const crossingPulseWeave: PatternGenerator = {
  name: 'crossing-pulse-weave',
  displayName: 'Crossing Pulse Weave',
  description: 'A square over-and-under woven lattice whose crossing points brighten in a ring of pulses rippling out from the center',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset places still frame mid-pulse.
    const phase = loopPhase(options.timeSec, 4, pulseCycles) + Math.PI;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const n = Math.max(3, Math.round(cells * granularity));
    const stepX = width / n;
    const stepY = height / n;
    const bandW = Math.min(stepX, stepY) * 0.42;
    const warp = palette[0];
    const weft = palette[1 % palette.length];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    // Draw warp (vertical) and weft (horizontal) bands as the woven base.
    ctx.fillStyle = warp;
    for (let i = 0; i <= n; i++) {
      ctx.fillRect(i * stepX - bandW / 2, 0, bandW, height);
    }
    ctx.fillStyle = weft;
    for (let j = 0; j <= n; j++) {
      ctx.fillRect(0, j * stepY - bandW / 2, width, bandW);
    }

    // Crossing pulses: brighten each crossing by its distance-from-center phase.
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const x = i * stepX;
        const y = j * stepY;
        const d = Math.hypot(x - cx, y - cy) / maxR;
        const pulse = 0.5 + 0.5 * Math.cos(d * Math.PI * 2 * pulseCycles - phase);
        // Over-cell colour determines which band sits on top at this crossing.
        const over = (i + j) % 2 === 0 ? warp : weft;
        ctx.fillStyle = lerpColor(over, '#ffffff', pulse * 0.7);
        const s = bandW * (0.7 + 0.5 * pulse);
        ctx.fillRect(x - s / 2, y - s / 2, s, s);
      }
    }
  },
};
