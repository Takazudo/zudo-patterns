import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bights',
    label: 'Turk’s-Head Bights',
    min: 4,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * turks-head-roundel-spin — a circular Turk's-head knot drawn as a
 * Lissajous-style rose threading in and out of itself, rotating slowly about
 * the canvas center while a highlight sweeps around the ring.
 *
 * Motion: the whole roundel rotates by an integer number of full turns over the
 * 4s loop (seamless). A phase offset places the still frame mid-rotation.
 */
// scheme-mode: indexed — concentric rope passes take successive fgColors entries
export const turksHeadRoundelSpin: PatternGenerator = {
  name: 'turks-head-roundel-spin',
  displayName: 'Turk’s-Head Roundel Spin',
  description: 'A circular Turk’s-head rope knot that turns steadily about its center while a glint of light travels around the woven ring',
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
    const bights = Math.round(getParam(options, paramDefs, 'bights'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset keeps the still frame mid-rotation.
    const phase = loopPhase(options.timeSec, 4, spinCycles) + Math.PI * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.42;
    const samples = Math.max(160, Math.floor(360 * granularity));

    ctx.lineCap = 'round';
    ctx.lineWidth = radius * 0.1;

    // Turk's-head as a rose curve: r(θ) modulated by `bights` lobes, swept twice
    // round so the strand weaves over and under itself.
    const passes = 2;
    for (let pass = 0; pass < passes; pass++) {
      const base = palette[pass % palette.length];
      const passPhase = phase + (pass * Math.PI) / bights;
      ctx.strokeStyle = base;
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const t = (i / samples) * Math.PI * 2;
        const r = radius * (0.7 + 0.3 * Math.cos(bights * t + passPhase));
        const a = t + phase;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Highlight glint travelling around the ring.
    const glintT = ((phase / (Math.PI * 2)) % 1) * Math.PI * 2;
    const segs = Math.max(20, Math.floor(40 * granularity));
    ctx.lineWidth = radius * 0.12;
    for (let i = 0; i < segs; i++) {
      const t = glintT + (i / segs) * 0.7;
      const r = radius * (0.7 + 0.3 * Math.cos(bights * t + phase));
      const a = t + phase;
      const fade = 1 - i / segs;
      ctx.strokeStyle = lerpColor(palette[0], '#ffffff', fade * 0.85);
      const x0 = cx + Math.cos(a) * r;
      const y0 = cy + Math.sin(a) * r;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + 1, y0);
      ctx.stroke();
    }
  },
};
