import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * chakra-spin — a grid of Ashoka-chakra wheels (the 24-spoke dharma wheel of the
 * Indian flag), each rim of spokes rotating steadily about its hub while a
 * traveling brightness wave runs around the wheel so spokes glint in sequence.
 *
 * Motion: every wheel rotates by `phase` (one full turn over the 4s loop) and a
 * per-spoke shimmer `sin(angle − phase)` sweeps the glint, both seamless at t=4s.
 */
// scheme-mode: indexed — spoke ink from fgColors, glint lerped toward an accent
export const chakraSpin: PatternGenerator = {
  name: 'chakra-spin',
  displayName: 'Chakra Spin',
  description: 'A field of Ashoka-chakra dharma wheels, each turning steadily about its hub while a glint of light chases around the rim of spokes',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const baseCell = Math.min(width, height) / 3;
    const cell = Math.max(18, baseCell / granularity);
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cell;
        const cy = (r + 0.5) * cell;
        const rad = cell * 0.42;
        const rimInk = palette[(r * cols + c) % palette.length];
        const accent = palette[(r * cols + c + 1) % palette.length];
        // Each wheel turns one full rotation over the loop.
        const spin = phase;

        ctx.lineCap = 'round';
        for (let k = 0; k < spokes; k++) {
          const a = (k / spokes) * Math.PI * 2 + spin;
          // Glint chases around the rim.
          const glint = 0.5 + 0.5 * Math.sin(a - phase * 2);
          ctx.strokeStyle = lerpColor(lerpColor(rimInk, bg, 0.3), accent, glint);
          ctx.lineWidth = Math.max(1, rad * (0.06 + 0.05 * glint));
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * rad * 0.18, cy + Math.sin(a) * rad * 0.18);
          ctx.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
          ctx.stroke();
        }
        // Outer rim ring.
        ctx.strokeStyle = lerpColor(rimInk, bg, 0.2);
        ctx.lineWidth = Math.max(1, rad * 0.08);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.stroke();
        // Hub.
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
