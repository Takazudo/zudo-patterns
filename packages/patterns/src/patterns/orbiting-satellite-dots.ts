import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'centers',
    label: 'Ring Density',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'satellites',
    label: 'Satellites',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * orbiting-satellite-dots — a grid of small static ring centers, each ringed by
 * a cluster of satellite dots that orbit their host ring like electrons around a
 * nucleus, with alternating orbital directions for visual interest.
 *
 * Motion: every satellite advances one full orbit over the 4s loop (seamless);
 * odd-indexed rings spin counter to even ones.
 */
// scheme-mode: indexed — ring outlines + satellites cycle fgColors
export const orbitingSatelliteDots: PatternGenerator = {
  name: 'orbiting-satellite-dots',
  displayName: 'Orbiting Satellite Dots',
  description: 'A grid of ring centers each circled by satellite dots that orbit their host like electrons, with neighboring rings spinning in opposite directions',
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
    const centers = Math.round(getParam(options, paramDefs, 'centers'));
    const satellites = Math.round(getParam(options, paramDefs, 'satellites'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const cols = Math.max(2, Math.round(centers * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 1;
    const orbitR = cell * 0.32;
    const ringR = cell * 0.12;
    const dotR = cell * 0.06;

    // One full orbit per loop; +0.2 turn offset so t=0 is mid-orbit.
    const spin = loopPhase(options.timeSec, 4, 1) + Math.PI * 0.4;

    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        const ringColor = palette[idx % palette.length];
        const dotColor = palette[(idx + 1) % palette.length];
        const dir = (r + c) % 2 === 0 ? 1 : -1;

        // Host ring.
        ctx.strokeStyle = withAlpha(ringColor, 0.5);
        ctx.lineWidth = Math.max(1, cell * 0.02);
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        // Orbiting satellites. The orbit radius also breathes once per loop so
        // the half-loop frame (t=2) differs in scale, not just angle — this
        // guarantees t=0 ≠ t=2 even when the angular set is π-symmetric.
        const breathe = 1 + 0.35 * Math.sin(spin);
        for (let s = 0; s < satellites; s++) {
          const a = dir * spin + (s / satellites) * Math.PI * 2;
          const sx = cx + Math.cos(a) * orbitR * breathe;
          const sy = cy + Math.sin(a) * orbitR * breathe;
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
        idx++;
      }
    }
  },
};
