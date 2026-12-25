import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Carp Rows',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * koinobori-ripple — rows of koinobori (carp streamers) flown for Children's
 * Day, drawn as overlapping scale-rows in a fish body. A wind ripple travels
 * tail-to-mouth so the streamers undulate as if filled with wind.
 *
 * Motion: body centreline waves by `sin(phase − x)` and scale rows shimmer on
 * the same single-cycle phase, so t=0 ≡ t=4s — seamless ripple.
 */
// scheme-mode: indexed — carp body + scales from fgColors
export const koinoboriRipple: PatternGenerator = {
  name: 'koinobori-ripple',
  displayName: 'Koinobori Ripple',
  description: 'Rows of carp-streamer koinobori whose scaled bodies undulate as a wind ripple travels from tail to mouth, the overlapping scales shimmering along the way',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const rowH = height / rows;
    // Scale columns along the body; granularity controls scale fineness.
    const scaleCols = Math.max(5, Math.round((width / rowH) * 3 * granularity));
    const scaleW = width / scaleCols;
    const accent = palette[palette.length > 1 ? 1 : 0];

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      const midY = (r + 0.5) * rowH;
      const bodyCol = lerpColor(palette[r % palette.length], bg, 0.12);
      const dir = r % 2 === 0 ? 1 : -1;
      // Body half-height tapers from head (full) to tail (thin).
      for (let sc = 0; sc < scaleCols; sc++) {
        const tx = sc / scaleCols;
        const x = sc * scaleW;
        // Undulating wave runs along the streamer.
        const wave = Math.sin(phase * dir - tx * Math.PI * 3) * rowH * 0.16;
        const taper = 0.35 + 0.55 * (1 - tx);
        const half = rowH * 0.5 * taper;
        const cy = midY + wave;
        // Two rows of overlapping scales, top and bottom.
        for (let sr = -1; sr <= 1; sr++) {
          const sy = cy + sr * half * 0.55;
          const shim = 0.5 + 0.5 * Math.sin(phase - tx * 4 + sr);
          ctx.fillStyle = lerpColor(bodyCol, accent, 0.2 + 0.4 * shim);
          ctx.beginPath();
          ctx.arc(x + scaleW * 0.5, sy, scaleW * 0.55, Math.PI, Math.PI * 2);
          ctx.fill();
        }
      }
      // Eye near the mouth (left end).
      ctx.fillStyle = lerpColor(accent, bg, 0.1);
      ctx.beginPath();
      ctx.arc(scaleW * 1.2, midY + Math.sin(phase * dir) * rowH * 0.16, rowH * 0.1, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
