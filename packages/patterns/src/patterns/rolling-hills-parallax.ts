import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layers',
    label: 'Hill Layers',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'humps',
    label: 'Humps per Layer',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rolling-hills-parallax — overlapping rounded hill silhouettes stacked back
 * to front, each layer scrolling sideways at its own speed so nearer ridges
 * slide past distant ones, producing layered parallax depth in motion.
 *
 * Motion: layer L scrolls by phase·(L+1) — every layer completes a whole
 * number of horizontal periods over the 4s loop, so all of them realign at
 * t=4s. rand only selects each ridge's tint.
 */
// scheme-mode: indexed — hill layers cycle through fgColors front-to-back
export const rollingHillsParallax: PatternGenerator = {
  name: 'rolling-hills-parallax',
  displayName: 'Rolling Hills Parallax',
  description: 'Stacked rounded hill silhouettes each scrolling sideways at its own speed so near ridges slide past distant ones for layered parallax depth',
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
    const humps = Math.round(getParam(options, paramDefs, 'humps'));
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity sharpens each ridge by sampling more columns.
    const cols = Math.max(48, Math.floor(150 * granularity));
    const step = width / cols;

    // Back (high) to front (low); front layers scroll faster (parallax).
    for (let L = layers + 3; L >= 0; L--) {
      const depth = L / (layers + 3);
      const baseY = height * (0.25 + depth * 0.6);
      const amp = height * (0.08 + depth * 0.12);
      const speed = layers + 4 - L; // nearer layer (smaller L) → larger speed
      const tint = lerpColor(palette[L % palette.length], bg, depth * 0.4);

      ctx.fillStyle = tint;
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let c = 0; c <= cols; c++) {
        const x = c * step;
        const u = (x / width) * Math.PI * 2 * humps;
        const y = baseY + Math.sin(u - phase * speed + L) * amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fill();
    }
  },
};
