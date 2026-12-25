import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wings',
    label: 'Nested Wings',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'flutterDepth',
    label: 'Flutter Depth',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * butterfly-curve-flutter — Fay's transcendental butterfly curve
 *   r(θ) = e^(sin θ) − 2·cos(4θ) + sin⁵((2θ − π)/24)
 * drawn as nested, progressively scaled copies. A time-driven "flutter" term
 * radially pinches and spreads the wings while the whole swarm slowly spins,
 * so the butterflies look like they are beating their wings.
 *
 * Motion: both the flutter (cosine of loopPhase) and the rotation (an integer
 * number of full turns over the 4s loop) return to their start at t=4s, so the
 * frame at t=0 is identical to the frame at t=4s — a seamless loop.
 */
// scheme-mode: indexed — each nested butterfly outline steps through fgColors
export const butterflyCurveFlutter: PatternGenerator = {
  name: 'butterfly-curve-flutter',
  displayName: 'Butterfly Curve Flutter',
  description: "Nested Fay's-butterfly curves whose wings beat in and out as a flutter wave ripples through them while the swarm slowly spins",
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
    const wings = Math.round(getParam(options, paramDefs, 'wings'));
    const flutterDepth = getParam(options, paramDefs, 'flutterDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);

    // Granularity sets the angular sampling resolution of each butterfly outline.
    const samples = Math.max(240, Math.floor(720 * granularity));

    const phase = loopPhase(options.timeSec, 4, 1);
    // One full spin of the whole swarm over the loop (seamless: integer turns).
    const spin = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = Math.max(1, minDim * 0.01);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const cosSpin = Math.cos(spin);
    const sinSpin = Math.sin(spin);

    for (let w = 0; w < wings; w++) {
      // Nested copies shrink inward; each wing flutters slightly out of phase.
      const scale = (minDim * 0.07) * (1 + w * 0.6);
      const wingPhase = phase + (w / wings) * Math.PI;
      ctx.strokeStyle = palette[w % palette.length];
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const theta = (i / samples) * Math.PI * 2 * 6; // 6 turns trace the full curve
        // Fay's transcendental butterfly curve.
        const r =
          Math.exp(Math.sin(theta)) -
          2 * Math.cos(4 * theta) +
          Math.pow(Math.sin((2 * theta - Math.PI) / 24), 5);
        // Flutter: radial breathing keyed to the wing angle and loop phase.
        const flutter = 1 + flutterDepth * Math.cos(wingPhase + 2 * theta);
        const rr = r * scale * flutter;
        // Local coordinates of the butterfly outline.
        const lx = Math.sin(theta) * rr;
        const ly = Math.cos(theta) * rr;
        // Rotate the whole swarm by the spin angle.
        const x = cx + lx * cosSpin - ly * sinSpin;
        const y = cy + lx * sinSpin + ly * cosSpin;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
