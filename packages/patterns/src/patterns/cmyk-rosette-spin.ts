import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Screen Spacing',
    min: 8,
    max: 26,
    step: 1,
    defaultValue: 14,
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
 * cmyk-rosette-spin — three overlaid halftone screens (cyan/magenta/yellow stand-ins
 * from the palette) at the classic 15°/45°/75° offsets, with the whole stack of
 * screen angles rotating together so the interference rosette turns. Distinct from
 * the static `cmyk-rosette`: the shared screen rotation animates the moiré flower.
 *
 * Motion: a global rotation θ = phase·0.25 is added to every screen's angle. A full
 * loop rotates the stack by 90°·cycles — and a square dot screen is symmetric under
 * 90° rotation about its center — so t=0 ≡ t=4s (seamless), while the loop midpoint
 * sits at a 45°·cycles rotation (no square-grid symmetry), visibly distinct.
 */
// scheme-mode: cmyk-emulated — three fgColors screened at process angles over bg
export const cmykRosetteSpin: PatternGenerator = {
  name: 'cmyk-rosette-spin',
  displayName: 'CMYK Rosette Spin',
  description: 'Three process-color halftone screens at 15/45/75 degree offsets rotate together, turning their interference rosette like a spinning four-color print flower',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(5, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    // A square dot screen is symmetric under 90° rotation, so a full loop must total
    // a multiple of 90°: rotate at quarter-rate → full loop = 90° (seamless), and the
    // loop midpoint = 45° (no square-grid symmetry → visibly distinct still vs mid).
    const spin = phase * 0.25;
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const screenAngles = [15, 45, 75].map((d) => (d * Math.PI) / 180 + spin);

    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.hypot(width, height);
    const cols = Math.ceil(diag / spacing) + 4;
    const rows = Math.ceil(diag / spacing) + 4;
    const r = spacing * 0.34;

    ctx.globalAlpha = 0.55;
    for (let s = 0; s < 3; s++) {
      const ang = screenAngles[s];
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ctx.fillStyle = palette[s % palette.length];
      for (let gy = -rows; gy < rows; gy++) {
        for (let gx = -cols; gx < cols; gx++) {
          const lx = gx * spacing;
          const ly = gy * spacing;
          // Rotate each screen's local grid into canvas space about the center.
          const px = cx + lx * ca - ly * sa;
          const py = cy + lx * sa + ly * ca;
          if (px < -spacing || px > width + spacing || py < -spacing || py > height + spacing) continue;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
  },
};
