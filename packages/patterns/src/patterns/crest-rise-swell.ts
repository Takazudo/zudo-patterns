import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layers',
    label: 'Swell Layers',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'crestSharp',
    label: 'Crest Sharpness',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'riseCycles',
    label: 'Rise Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * crest-rise-swell — overlapping crested swell silhouettes (sharp peaks, flat
 * troughs) that rise from the bottom edge and recede, like a tide swelling up the
 * canvas and draining back, with each layer slightly lagging the one behind it.
 *
 * Motion: every layer's baseline is driven by sin(riseCycles·t) plus a per-layer
 * lag, running integer cycles over the 4s loop so t=0 ≡ t=4s (seamless). Crest
 * colour is a depth lerp between two palette picks. rand only sets layer colours.
 */
// scheme-mode: indexed — swell layers lerp between two fgColors by depth
export const crestRiseSwell: PatternGenerator = {
  name: 'crest-rise-swell',
  displayName: 'Crest Rise Swell',
  description: 'Crested swell silhouettes with sharp peaks that rise up from the bottom edge and recede like a tide swelling and draining',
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
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const crestSharp = Math.round(getParam(options, paramDefs, 'crestSharp'));
    const riseCycles = Math.round(getParam(options, paramDefs, 'riseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity multiplies the horizontal crest frequency (finer swell).
    const count = Math.max(2, layers);
    const phase = loopPhase(options.timeSec, 4, riseCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cA = palette[0];
    const cB = palette[palette.length > 1 ? 1 : 0];
    const segments = Math.max(32, Math.floor(64 * granularity));
    const freq = 2 + granularity;

    // Back-to-front so nearer (lower) swells overlap farther ones.
    for (let i = count - 1; i >= 0; i--) {
      const depth = i / (count - 1 || 1);
      const lag = i * 0.8;
      const rise = (Math.sin(phase - lag) * 0.5 + 0.5) * height * 0.55;
      const baseY = height - rise - depth * height * 0.15;
      const amp = (1 - depth) * height * 0.12 + 6;
      ctx.fillStyle = lerpColor(cA, cB, depth);
      ctx.beginPath();
      ctx.moveTo(width, height);
      ctx.lineTo(0, height);
      for (let s = 0; s <= segments; s++) {
        const x = (s / segments) * width;
        const k = (x / width) * Math.PI * 2 * freq + i * 1.3;
        // Sharpened crest: raise |sin| to a power, keep sign of trough flat.
        const w = Math.pow(Math.abs(Math.sin(k * 0.5)), crestSharp);
        const y = baseY - w * amp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
