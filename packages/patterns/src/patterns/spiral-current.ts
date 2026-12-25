import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spirals',
    label: 'Spiral Count',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'turns',
    label: 'Coil Turns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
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
 * spiral-current — a tiled field of Celtic triple/double-spiral coils that
 * rotate continuously, so the tightly wound currents appear to spin inward and
 * pull the eye toward each spiral's eye.
 *
 * Motion: every coil's angular start offset advances with the spin phase while
 * dots are placed along the Archimedean arm, producing a steady rotation.
 * Integer spinCycles over 4s keep the rotation loop-seamless.
 */
// scheme-mode: indexed — each spiral arm cycles through fgColors along its coil
export const spiralCurrent: PatternGenerator = {
  name: 'spiral-current',
  displayName: 'Spiral Current',
  description: 'Tiled Celtic spiral coils that rotate continuously, their tightly wound currents spinning inward toward each spiral eye',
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
    const spirals = Math.round(getParam(options, paramDefs, 'spirals'));
    const turns = Math.round(getParam(options, paramDefs, 'turns'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const cell = Math.max(width, height) / Math.max(1, 2.2 * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell * 0.42;
    const steps = 70;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        // Adjacent tiles spin in opposite directions for a current-like weave.
        const dir = (r + c) % 2 === 0 ? 1 : -1;
        for (let s = 0; s < spirals; s++) {
          const armOffset = (s * (Math.PI * 2)) / spirals;
          for (let i = 0; i < steps; i++) {
            const tt = i / steps;
            const ang = armOffset + dir * (phase + tt * turns * Math.PI * 2);
            const rad = maxR * tt;
            const px = cx + Math.cos(ang) * rad;
            const py = cy + Math.sin(ang) * rad;
            ctx.fillStyle = withAlpha(palette[(s + i) % palette.length], 0.85);
            ctx.beginPath();
            ctx.arc(px, py, Math.max(0.8, maxR * 0.04 * (1 - tt * 0.4)), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
