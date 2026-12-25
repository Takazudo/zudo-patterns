import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Agate Bands',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * geode-ring-pulse — concentric agate/geode bands that breathe: a brightness
 * pulse expands outward through the rings like growth lines catching light.
 *
 * Motion: a travelling brightness front moves through the band index by loop
 * phase, wrapping at the loop end (t=0 ≡ t=4s). The bands themselves are
 * static concentric rings; only the illuminated front moves outward.
 */
// scheme-mode: indexed — successive rings cycle through fgColors, brightened where the pulse front sits
export const geodeRingPulse: PatternGenerator = {
  name: 'geode-ring-pulse',
  displayName: 'Geode Ring Pulse',
  description: 'Concentric agate geode bands that breathe, a brightness front expanding outward through the rings like growth lines catching light',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the outer radius (tighter/looser banding).
    const maxR = Math.hypot(width, height) * 0.55 * granularity;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const front = (phase / (Math.PI * 2)) % 1;

    const cx = width / 2;
    const cy = height / 2;

    // Draw outer→inner so inner rings paint on top (no AA gaps).
    for (let i = bands; i >= 1; i--) {
      const rOuter = (i / bands) * maxR;
      const norm = i / bands;
      // Distance of this ring from the travelling pulse front (wrapped).
      let d = Math.abs(norm - front);
      if (d > 0.5) d = 1 - d;
      const glow = Math.max(0, 1 - d * 6);
      const base = palette[i % palette.length];
      ctx.fillStyle = lerpColor(base, '#ffffff', glow * 0.8);
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
    }
  },
};
