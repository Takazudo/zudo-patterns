import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Rosette Petals',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Concentric Rings',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * roundel-revolve — a carved stone roundel of radiating petals nested inside
 * concentric rings, where adjacent rings counter-rotate so the medallion appears
 * to slowly turn like a rose window. Each ring completes an integer number of
 * revolutions per loop so the carving lands on its start position at t=4s.
 */
// scheme-mode: indexed — each concentric ring takes its own fgColor
export const roundelRevolve: PatternGenerator = {
  name: 'roundel-revolve',
  displayName: 'Roundel Revolve',
  description:
    'A carved classical medallion of radiating petals in nested rings that counter-rotate, turning the rose-window roundel like a slowly revolving stone wheel.',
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
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    // granularity now seed-randomizes (pgen#3474) up to 5×; without a cap a large
    // value pushes maxR so far that every rotating petal lands off-canvas, leaving
    // only the phase-independent central boss → the roundel appears frozen. Clamp
    // the framing zoom so the revolving petals stay within the canvas.
    const framedGranularity = Math.min(granularity, 1.5);
    const maxR = (Math.min(width, height) / 2) * 0.95 * framedGranularity;

    for (let ring = 0; ring < rings + 4; ring++) {
      if (ring >= rings) break;
      const rOuter = maxR * (1 - ring / (rings + 0.5));
      const rInner = rOuter * 0.45;
      // Alternate rings spin in opposite directions.
      const dir = ring % 2 === 0 ? 1 : -1;
      const ringPhase = phase * dir;
      const color = palette[ring % palette.length];
      ctx.fillStyle = color;
      const p = petals + ring;
      for (let i = 0; i < p; i++) {
        const a = (i / p) * Math.PI * 2 + ringPhase;
        const px = cx + Math.cos(a) * (rOuter + rInner) * 0.5;
        const py = cy + Math.sin(a) * (rOuter + rInner) * 0.5;
        const petalR = (rOuter - rInner) * 0.55 + 1;
        ctx.beginPath();
        ctx.ellipse(px, py, petalR, petalR * 0.55, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(color, 0.6);
      ctx.lineWidth = Math.max(1, maxR * 0.02);
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Central boss.
    ctx.fillStyle = palette[(rings) % palette.length];
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, maxR * 0.12), 0, Math.PI * 2);
    ctx.fill();
  },
};
