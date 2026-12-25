import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 6,
    max: 36,
    step: 2,
    defaultValue: 16,
  },
  granularityParam(),
];

/**
 * concentric-spin-grid — a polar graph-paper grid (concentric rings + radial
 * spokes) where the spoke set rotates continuously about the centre while the
 * rings stay put, like a radar plot turning.
 *
 * Motion: the spoke field rotates by an integer number of full turns over the
 * loop (seamless), modulated by `spokes` so the rotation lands on an identical
 * spoke alignment.
 */
// scheme-mode: indexed — rings and spokes drawn from fgColors
export const concentricSpinGrid: PatternGenerator = {
  name: 'concentric-spin-grid',
  displayName: 'Concentric Spin Grid',
  description: 'A polar graph-paper grid of concentric rings whose radial spokes rotate steadily like a turning radar sweep',
  paramDefs,

  animatable: {
    defaultDurationMs: 6000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringColor = palette[0];
    const spokeColor = palette[palette.length > 1 ? 1 : 0];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    // Granularity scales how many rings fit: higher granularity = tighter rings.
    const ringStep = maxR / (rings * granularity);

    // One full rotation per loop.
    const rot = loopPhase(options.timeSec, 6, 1);

    // Concentric rings (static).
    ctx.strokeStyle = withAlpha(ringColor, 0.7);
    ctx.lineWidth = 1.2;
    for (let i = 1; i * ringStep <= maxR; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, i * ringStep, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Rotating spokes.
    ctx.strokeStyle = withAlpha(spokeColor, 0.7);
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2 + rot;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      ctx.stroke();
    }
  },
};
