import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threads',
    label: 'Zari Threads',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * shimmer-zari — vertical zari (metallic brocade) threads over which a diagonal
 * band of highlight travels, mimicking light catching gold thread as a silk sari
 * is turned. Threads stay put; only the specular sheen sweeps across them.
 *
 * Motion: the highlight band's diagonal position is loopPhase-driven and wraps
 * exactly once per loop, so the sheen leaves the right edge and re-enters the
 * left seamlessly at t=4s.
 */
// scheme-mode: indexed — base threads cycle fgColors; sheen lightens toward white
export const shimmerZari: PatternGenerator = {
  name: 'shimmer-zari',
  displayName: 'Shimmer Zari',
  description: 'Vertical metallic brocade threads with a diagonal specular highlight that sweeps across them like light catching gold zari on a turning sari',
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
    const threads = Math.round(getParam(options, paramDefs, 'threads'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const count = Math.max(4, Math.round(threads * granularity));
    const colW = width / count;

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    // Diagonal sheen centre travels across the full diagonal extent once/loop.
    const span = width + height;
    const sheenCenter = (phase / (Math.PI * 2)) * span;
    const sheenWidth = span * 0.22;

    // +4 extra threads keep the field full under granularity scale-up.
    for (let i = 0; i < count + 4; i++) {
      const x = i * colW;
      if (x > width) break;
      const base = palette[i % palette.length];
      ctx.fillStyle = base;
      ctx.fillRect(x, 0, Math.ceil(colW) + 1, height);

      // Sample the diagonal sheen intensity at the column's mid-height.
      const diag = x + height * 0.5;
      const d = Math.abs(diag - sheenCenter);
      if (d < sheenWidth) {
        const intensity = 1 - d / sheenWidth;
        ctx.fillStyle = withAlpha('#ffffff', intensity * 0.6);
        ctx.fillRect(x, 0, Math.ceil(colW) + 1, height);
      }
    }
  },
};
