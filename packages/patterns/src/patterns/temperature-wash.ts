import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  lerpColor,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'warmth',
    label: 'Warmth Range',
    min: 0.1,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'centerLift',
    label: 'Center Lift',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * temperature-wash — an even full-field color-temperature wash: a soft base tint
 * whose hue glides uniformly between a warm and a cool cast, as if the ambient
 * light in a room were slowly warming and cooling. Unlike color-temperature-shift
 * there is NO spatial boundary — the whole canvas shifts temperature together.
 *
 * Motion: the hue/temperature offset is a cos(phase) over one cycle per 4s loop,
 * so the warmest t=0 cast returns exactly at t=4s.
 */
// scheme-mode: semantic — one fg base tint, hue-shifted warm↔cool over time
export const temperatureWash: PatternGenerator = {
  name: 'temperature-wash',
  displayName: 'Temperature Wash',
  description: 'An even full-field tint whose hue glides uniformly between warm and cool like ambient light slowly changing',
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
    const warmth = getParam(options, paramDefs, 'warmth');
    const centerLift = getParam(options, paramDefs, 'centerLift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const base = fgColors[0] ?? bg;
    const phase = loopPhase(options.timeSec, 4, 1);
    // cos(phase): warmest at t=0, cooling and returning over the loop.
    const temp = Math.cos(phase);

    // Fixed warm/cool reference casts — chosen so the wash reads as a temperature
    // change even when the base color is desaturated/grayscale.
    const WARM = '#ffb066';
    const COOL = '#6fa8ff';
    // temp ∈ [-1,1]: +1 → fully warm, -1 → fully cool. warmth caps the cast strength.
    const castStrength = Math.abs(temp) * warmth;
    const cast = temp >= 0 ? WARM : COOL;
    const tinted = lerpColor(base, cast, castStrength);

    // Even full-field wash of the temperature-shifted tint.
    ctx.fillStyle = lerpColor(bg, tinted, 0.85);
    ctx.fillRect(0, 0, width, height);

    // A very gentle central lift gives the flat wash some air without a hard edge.
    if (centerLift > 0) {
      const cx = width / 2;
      const cy = height / 2;
      // Granularity scales the lift radius (higher = broader, softer center).
      const radius = Math.hypot(cx, cy) * (0.6 + 0.3 * Math.min(2, granularity));
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, withAlpha(tinted, centerLift));
      grad.addColorStop(1, withAlpha(tinted, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  },
};
