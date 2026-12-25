import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'points',
    label: 'Rosette Points',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * star-rosette-breathe — a field of concentric star rosettes whose inner-to-outer
 * radius ratio expands and contracts smoothly, so each star "breathes" — points
 * lengthening then drawing back without ever rotating.
 *
 * Motion: the star's spike depth = sin(phase), so it pulses once per cycle and
 * returns to its t=0 silhouette at t=4s.
 */
// scheme-mode: indexed — concentric layers step through fgColors outward
export const starRosetteBreathe: PatternGenerator = {
  name: 'star-rosette-breathe',
  displayName: 'Star Rosette Breathe',
  description: 'A grid of concentric Islamic star rosettes whose points smoothly lengthen and retract in a breathing pulse, without any rotation',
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
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    // spike depth swells from its t=0 silhouette to a deep contraction and back;
    // (1−cos)/2 is 0 at t=0 and 1 at the half-loop, so the breath is asymmetric
    // across the loop (the half-frame is the most-contracted, not the still-frame).
    const breath = (1 - Math.cos(phase)) / 2;
    const innerRatio = 0.6 - 0.34 * breath;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(18, (Math.min(width, height) / 3) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const layers = 3;
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    ctx.lineJoin = 'round';

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        for (let l = layers - 1; l >= 0; l--) {
          const r = cell * 0.46 * ((l + 1) / layers);
          const inner = r * innerRatio;
          ctx.fillStyle = pick(gx + gy + l);
          ctx.beginPath();
          for (let p = 0; p <= points * 2; p++) {
            const a = (p / (points * 2)) * Math.PI * 2 - Math.PI / 2;
            const rad = p % 2 === 0 ? r : inner;
            const x = cx + Math.cos(a) * rad;
            const y = cy + Math.sin(a) * rad;
            if (p === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
