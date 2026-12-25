import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'crevasses',
    label: 'Crevasse Density',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'shear',
    label: 'Flow Shear',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Ice Scale' }),
];

/**
 * glacier-creep — a glacier's surface of transverse crevasse striations that
 * creep slowly downslope while shearing, so the bands of ice visibly slide and
 * bend the way a glacier flows around its valley.
 *
 * Motion: the striation field is translated downslope by `phase` and sheared by
 * a `sin(phase)` term; one whole cycle over 4s keeps frame 0 ≡ frame 4s
 * (seamless creep).
 */
// scheme-mode: indexed — ice and crevasse bands ramp through fgColors
export const glacierCreep: PatternGenerator = {
  name: 'glacier-creep',
  displayName: 'Glacier Creep',
  description: 'Transverse crevasse striations of a glacier that creep downslope and shear sideways as the ice river flows through its valley',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const crevasses = Math.round(getParam(options, paramDefs, 'crevasses'));
    const shear = Math.round(getParam(options, paramDefs, 'shear'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const bandFreq = (crevasses * 2 * Math.PI) / height;
    // Faster-moving ice at the valley center, slower at the margins (laminar flow).
    const shearAmt = (shear / 3) * width * 0.18;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Cross-valley velocity profile (parabolic): center moves most.
        const cv = 1 - Math.pow((x / width) * 2 - 1, 2);
        // Downslope advance + shear bend of the crevasse field.
        const flow = phase + shearAmt * bandFreq * cv * Math.sin(phase);
        const s = Math.sin(y * bandFreq + flow);
        const u = (s + 1) / 2;
        const band = Math.floor(u * (palette.length - 1));
        const frac = u * (palette.length - 1) - band;
        const c0 = palette[band % palette.length];
        const c1 = palette[(band + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
