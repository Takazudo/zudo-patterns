import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Lattice Cells',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'glowCycles',
    label: 'Glow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * traveling-strand-glow — a square interlaced lattice where a bright bead of
 * light chases its way along the single continuous over-under cord.
 *
 * Motion: a narrow gaussian highlight indexes through the woven cells in order;
 * its position wraps an integer number of times over the 4s loop (seamless).
 */
// scheme-mode: indexed — cord and glow draw from successive fgColors
export const travelingStrandGlow: PatternGenerator = {
  name: 'traveling-strand-glow',
  displayName: 'Traveling Strand Glow',
  description: 'A square interlaced lattice with a bright bead of light that races along the single continuous over-and-under cord',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const glowCycles = Math.round(getParam(options, paramDefs, 'glowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, glowCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cord = palette[0];
    const glowColor = palette[1 % palette.length];

    // Granularity scales lattice resolution by adding sub-cells per cell.
    const sub = Math.max(1, Math.round(granularity));
    const n = (cells + 4) * sub;
    const cw = width / n;
    const ch = height / n;
    const total = n * n;
    // Bead position as a fractional cell index advanced by phase.
    const headPos = (phase / (2 * Math.PI)) * total;

    ctx.lineWidth = Math.max(1, Math.min(cw, ch) * 0.45);
    ctx.lineCap = 'round';

    let idx = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const cx = c * cw + cw / 2;
        const cy = r * ch + ch / 2;
        const over = (r + c) % 2 === 0;
        // Distance (wrapped) from the travelling head determines glow strength.
        let d = Math.abs(idx - (headPos % total));
        d = Math.min(d, total - d);
        const glow = Math.exp(-(d * d) / (2 * (total * 0.04) ** 2));
        ctx.strokeStyle = lerpColor(cord, glowColor, glow);
        ctx.beginPath();
        if (over) {
          ctx.moveTo(cx - cw / 2, cy - ch / 2);
          ctx.lineTo(cx + cw / 2, cy + ch / 2);
        } else {
          ctx.moveTo(cx + cw / 2, cy - ch / 2);
          ctx.lineTo(cx - cw / 2, cy + ch / 2);
        }
        ctx.stroke();
        idx++;
      }
    }
  },
};
