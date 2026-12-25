import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sources',
    label: 'Wave Sources',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * wave-interference-pulse — a per-pixel ripple-tank where several point sources
 * each emit expanding concentric wavefronts. The superposed amplitude is mapped
 * to colour, so bright/dark interference fringes ripple outward and beat against
 * one another as the wave phase advances.
 *
 * Motion: each source's outgoing phase advances a whole number of cycles over
 * the 4s loop (loopPhase), so the fringe field at t=0 equals that at t=4s.
 */
// scheme-mode: gradient — interference amplitude lerps between two fgColors
export const waveInterferencePulse: PatternGenerator = {
  name: 'wave-interference-pulse',
  displayName: 'Wave Interference Pulse',
  description: 'A ripple-tank field where several point sources emit expanding concentric wavefronts that superpose into bright and dark fringes pulsing outward and beating against each other',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs. Per-pixel double loop — kept low via the
  // granularity-controlled sample block size.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const sources = Math.round(getParam(options, paramDefs, 'sources'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colA = palette[0];
    const colB = palette[Math.min(1, palette.length - 1)];

    // granularity controls sample resolution and wavelength.
    const block = Math.max(1, Math.round(3 / granularity));
    const wavelength = (Math.min(width, height) / 6) / granularity;
    const k = (Math.PI * 2) / wavelength;

    // Fixed source positions on a circle — structural only (no rand for motion).
    const srcs: { x: number; y: number }[] = [];
    const cx = width / 2;
    const cy = height / 2;
    const ringR = Math.min(width, height) * 0.32;
    for (let s = 0; s < sources; s++) {
      const a = (s / sources) * Math.PI * 2;
      srcs.push({ x: cx + Math.cos(a) * ringR, y: cy + Math.sin(a) * ringR });
    }

    for (let y = 0; y < height; y += block) {
      for (let x = 0; x < width; x += block) {
        let sum = 0;
        for (const s of srcs) {
          const d = Math.hypot(x - s.x, y - s.y);
          sum += Math.sin(d * k - phase);
        }
        const t = (sum / sources + 1) / 2;
        ctx.fillStyle = lerpColor(colA, colB, t);
        ctx.fillRect(x, y, block, block);
      }
    }
  },
};
