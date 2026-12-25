import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'floatLength',
    label: 'Float Length',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'glideCycles',
    label: 'Glide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * satin-sheen-glide — long horizontal satin floats (the characteristic
 * many-over-one weave that gives satin its lustre), each drawn as a smooth bar,
 * with a vertical specular highlight band gliding left→right across all the
 * floats so the whole surface catches the light like satin turned under a lamp.
 *
 * Motion: the specular band's horizontal position advances an integer number of
 * full traversals over the 4s loop, so the sheen wraps seamlessly (t=0 ≡ t=4s).
 * The floats are static; rand only shuffles the palette. The glide is time-driven,
 * never PRNG-driven.
 */
// scheme-mode: indexed — each float row takes an fgColor; the gliding specular band lerps it toward bg
export const satinSheenGlide: PatternGenerator = {
  name: 'satin-sheen-glide',
  displayName: 'Satin Sheen Glide',
  description: 'Long horizontal satin floats with a vertical specular highlight gliding across them, so the lustrous weave catches the light like satin turned under a lamp',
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
    const floatLength = getParam(options, paramDefs, 'floatLength');
    const glideCycles = Math.round(getParam(options, paramDefs, 'glideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the number of float rows and the sample resolution.
    const rows = Math.max(4, Math.round(12 * granularity));
    const rh = height / rows;
    const samples = Math.max(24, Math.round(64 * granularity));
    const sw = width / samples;
    // Satin floats are offset row to row, with short interrupting "binding" gaps.
    const floatPx = width * floatLength;

    const phase = loopPhase(options.timeSec, 4, glideCycles);
    const sheenX = ((phase / (2 * Math.PI)) % 1) * width;
    const sheenW = width * 0.22;

    for (let row = 0; row < rows + 4; row++) {
      const rowColor = palette[row % palette.length];
      // Each row's float is shifted, so binding points stagger like real satin.
      const offset = (row * width * 0.17) % width;
      for (let s = 0; s < samples + 4; s++) {
        const x = s * sw;
        // Inside a float run? (binding gap shows the row's base colour darker)
        const along = (x + offset) % width;
        const onFloat = along < floatPx;
        let c = onFloat ? rowColor : lerpColor(rowColor, palette[(row + 1) % palette.length], 0.5);
        // Specular sheen band, wrapped horizontally.
        let d = Math.abs(x - sheenX);
        d = Math.min(d, width - d);
        const glow = Math.max(0, 1 - d / sheenW);
        if (glow > 0) c = lerpColor(c, bg, 0.75 * glow * glow);
        ctx.fillStyle = c;
        ctx.fillRect(x, row * rh, sw + 0.5, rh + 0.5);
      }
    }
  },
};
