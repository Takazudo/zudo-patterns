import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layers',
    label: 'Hill Layers',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'rollCycles',
    label: 'Roll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'hilliness',
    label: 'Hilliness',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * dune-parallax-roll — layered rolling hill silhouettes that scroll sideways at
 * different speeds (parallax): the near foreground hills roll fast, distant ridges
 * crawl, building a sense of depth as the whole scene drifts past.
 *
 * Motion: layer k scrolls by `phase·(k+1)` so nearer layers move faster; `phase`
 * runs integer roll cycles over the 4s loop and each layer's wave is periodic, so
 * the scene repeats at t=4s (seamless). rand only sets layer colours.
 */
// scheme-mode: indexed — parallax hill layers lerp through fgColors front to back
export const duneParallaxRoll: PatternGenerator = {
  name: 'dune-parallax-roll',
  displayName: 'Dune Parallax Roll',
  description: 'Layered rolling hill silhouettes that scroll sideways at different speeds, near hills fast and distant ridges slow, building parallax depth',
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
    const rollCycles = Math.round(getParam(options, paramDefs, 'rollCycles'));
    const hilliness = getParam(options, paramDefs, 'hilliness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const count = Math.max(2, layers);
    const phase = loopPhase(options.timeSec, 4, rollCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cFront = palette[0];
    const cBack = palette[palette.length > 1 ? palette.length - 1 : 0];
    const segments = Math.max(32, Math.floor(64 * granularity));

    // Back-to-front: distant ridges first, near hills overpaint them.
    for (let k = count - 1; k >= 0; k--) {
      const depth = k / (count - 1 || 1);
      // Nearer layers (low k) sit lower and roll faster.
      const baseY = height * (0.35 + depth * 0.5);
      const speed = (count - k);
      const scroll = phase * speed;
      const amp = hilliness * height * (1.2 - depth * 0.6);
      // Integer wave count keeps each layer periodic across the seam.
      const waves = 2 + k;
      ctx.fillStyle = lerpColor(cFront, cBack, depth);
      ctx.beginPath();
      ctx.moveTo(width, height);
      ctx.lineTo(0, height);
      for (let s = 0; s <= segments; s++) {
        const x = (s / segments) * width;
        const k2 = (x / width) * Math.PI * 2 * waves;
        const y = baseY + Math.sin(k2 + scroll) * amp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
