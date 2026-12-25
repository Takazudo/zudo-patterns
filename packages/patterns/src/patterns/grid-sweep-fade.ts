import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wedge',
    label: 'Sweep Width',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * grid-sweep-fade — a square lattice lit by a radar-style angular sweep: a wedge
 * of brightness rotates around the canvas center, igniting the grid cells it
 * passes over to full strength and leaving a long rotational fade behind it,
 * like a radar screen refreshing its grid.
 *
 * Motion: the sweep angle = phase; phase = one full revolution over 4s so the
 * wedge returns to its start at t=4s (seamless rotation).
 */
// scheme-mode: indexed — base cells in fg[0], the lit sweep edge in fg[1]
export const gridSweepFade: PatternGenerator = {
  name: 'grid-sweep-fade',
  displayName: 'Grid Sweep Fade',
  description: 'A square lattice scanned by a rotating radar wedge that brightens each cell as it passes and trails a long rotational fade behind, like a radar display refreshing its mesh',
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
    const wedge = Math.round(getParam(options, paramDefs, 'wedge'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseColor = fgColors[0] ?? bg;
    const litColor = fgColors[1] ?? baseColor;

    const cell = Math.max(8, 22 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const cx = width / 2;
    const cy = height / 2;
    // Trailing fade spans (wedge) tenths of a revolution behind the sweep edge.
    const trail = (wedge / 5) * Math.PI * 1.6 + 0.3;

    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        let ang = Math.atan2(y - cy, x - cx);
        // Angular distance BEHIND the sweep edge, wrapped to [0, 2π).
        let behind = phase - ang;
        behind = ((behind % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const intensity = behind < trail ? 1 - behind / trail : 0;
        const r2 = cell * 0.4;
        if (intensity > 0.02) {
          ctx.fillStyle = withAlpha(litColor, 0.3 + 0.7 * intensity);
        } else {
          ctx.fillStyle = withAlpha(baseColor, 0.22);
        }
        ctx.beginPath();
        ctx.arc(x, y, r2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
