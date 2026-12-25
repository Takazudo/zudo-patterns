import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Weave Tiles',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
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
 * weave-pulse-grid — a plain over-under basket weave whose horizontal and
 * vertical splints swell and recede in an alternating breathing pulse.
 *
 * Motion: a sinusoid widens the over-splints while narrowing the under-splints
 * and back; it completes integer cycles over the 4s loop (seamless), idle at t=0.
 */
// scheme-mode: indexed — warp and weft splints take two distinct fgColors
export const weavePulseGrid: PatternGenerator = {
  name: 'weave-pulse-grid',
  displayName: 'Weave Pulse Grid',
  description: 'A plain basket weave whose horizontal and vertical splints swell and recede in an alternating over-and-under breathing pulse',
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
    const tiles = Math.round(getParam(options, paramDefs, 'tiles'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warp = palette[0];
    const weft = palette[1 % palette.length];

    // Granularity scales the number of splints across the canvas.
    const n = Math.max(4, Math.round((tiles + 4) * Math.max(1, granularity)));
    const cw = width / n;
    const ch = height / n;
    // Pulse: over-splints fat near phase 0, thin near phase π.
    const pulse = 0.5 + 0.5 * Math.cos(phase);

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const horizOver = (r + c) % 2 === 0;
        const x = c * cw;
        const y = r * ch;
        if (horizOver) {
          const t = 0.25 + 0.55 * pulse;
          ctx.fillStyle = lerpColor(warp, '#ffffff', pulse * 0.2);
          ctx.fillRect(x, y + ch * (0.5 - t / 2), cw, ch * t);
        } else {
          const t = 0.25 + 0.55 * (1 - pulse);
          ctx.fillStyle = lerpColor(weft, '#000000', (1 - pulse) * 0.15);
          ctx.fillRect(x + cw * (0.5 - t / 2), y, cw * t, ch);
        }
      }
    }
  },
};
