import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dials',
    label: 'Dial Density',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'segments',
    label: 'Arc Segments',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * rotating-segment-dial — a grid of dial faces, each built from several broken
 * arc segments stacked on concentric tracks. The arcs on each track rotate at
 * different speeds, like a mechanical combination lock spinning its rings.
 *
 * Motion: track k rotates (k+1) full turns over the 4s loop (seamless); a
 * per-dial start offset keeps t=0 mid-rotation.
 */
// scheme-mode: indexed — arc tracks cycle fgColors per ring
export const rotatingSegmentDial: PatternGenerator = {
  name: 'rotating-segment-dial',
  displayName: 'Rotating Segment Dial',
  description: 'A grid of dial faces made of broken arc segments on concentric tracks, each track spinning at its own speed like a mechanical combination lock',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const dials = Math.round(getParam(options, paramDefs, 'dials'));
    const segments = Math.round(getParam(options, paramDefs, 'segments'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const cols = Math.max(2, Math.round(dials * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 1;
    const tracks = 3;
    const maxR = cell * 0.42;

    const base = loopPhase(options.timeSec, 4, 1) + Math.PI * 0.5;

    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        const dir = (r + c) % 2 === 0 ? 1 : -1;

        for (let k = 0; k < tracks; k++) {
          // Track radius also breathes once per loop so the half-loop frame
          // (t=2) differs even when an even segment count makes a π rotation
          // self-map. Breathing alone breaks the t=0 ≡ t=2 degeneracy.
          const breathe = 1 + 0.12 * Math.sin(base + k);
          const radius = maxR * ((k + 1) / tracks) * breathe;
          const color = palette[(idx + k) % palette.length];
          ctx.strokeStyle = withAlpha(color, 0.85);
          ctx.lineWidth = Math.max(1, maxR * 0.07);
          // Each track rotates at its own integer-cycle speed.
          const rot = dir * (base * (k + 1)) + (idx * 0.7);
          const arcSpan = (Math.PI * 2) / segments * 0.6;
          for (let s = 0; s < segments; s++) {
            const a0 = rot + (s / segments) * Math.PI * 2;
            ctx.beginPath();
            ctx.arc(cx, cy, radius, a0, a0 + arcSpan);
            ctx.stroke();
          }
        }
        idx++;
      }
    }
  },
};
