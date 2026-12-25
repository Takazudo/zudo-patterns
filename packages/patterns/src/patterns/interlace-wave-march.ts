import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Lattice Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * interlace-wave-march — a diagonal over-under interlace lattice across which a
 * diagonal brightness wave marches, lighting crossings as it passes.
 *
 * Motion: a planar cosine wave oriented along the diagonal translates across the
 * weave by integer cycles over the 4s loop (seamless), still at t=0.
 */
// scheme-mode: indexed — the two interlace diagonals draw from two fgColors
export const interlaceWaveMarch: PatternGenerator = {
  name: 'interlace-wave-march',
  displayName: 'Interlace Wave March',
  description: 'A diagonal over-and-under interlace lattice across which a diagonal band of brightness marches, lighting each crossing as it sweeps through',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cordA = palette[0];
    const cordB = palette[1 % palette.length];

    // Granularity scales the cell count of the interlace lattice.
    const n = Math.max(4, Math.round((density + 4) * Math.max(1, granularity)));
    const cw = width / n;
    const ch = height / n;

    ctx.lineWidth = Math.max(1.5, Math.min(cw, ch) * 0.4);
    ctx.lineCap = 'round';

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const cx = c * cw + cw / 2;
        const cy = r * ch + ch / 2;
        const over = (r + c) % 2 === 0;
        // Diagonal travelling wave: brightness depends on (r+c) minus phase.
        const u = ((r + c) / (n * 2)) * Math.PI * 2 * marchCycles;
        const wave = 0.5 + 0.5 * Math.cos(u - phase);
        const base = over ? cordA : cordB;
        ctx.strokeStyle = lerpColor(base, '#ffffff', wave * 0.6);
        ctx.beginPath();
        if (over) {
          ctx.moveTo(cx - cw / 2, cy - ch / 2);
          ctx.lineTo(cx + cw / 2, cy + ch / 2);
        } else {
          ctx.moveTo(cx + cw / 2, cy - ch / 2);
          ctx.lineTo(cx - cw / 2, cy + ch / 2);
        }
        ctx.stroke();
      }
    }
  },
};
