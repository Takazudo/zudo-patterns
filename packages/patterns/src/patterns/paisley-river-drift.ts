import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Boteh Rows',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * paisley-river-drift — rows of paisley boteh motifs flow horizontally like
 * leaves carried on a river current, each row drifting at its own steady speed
 * while the teardrops gently bob on a sine swell, suggesting a meandering ikat
 * river of paisleys.
 *
 * Motion: horizontal translation wraps by exactly one tile per cycle (seamless),
 * and a vertical bob is driven by loopPhase. Distinct from paisley-drift — here
 * whole rows TRANSLATE downstream at staggered speeds rather than rotating in
 * place.
 */
// scheme-mode: indexed — boteh bodies cycle through fgColors per row
export const paisleyRiverDrift: PatternGenerator = {
  name: 'paisley-river-drift',
  displayName: 'Paisley River Drift',
  description: 'Rows of teardrop boteh motifs floating downstream at staggered speeds while bobbing on a gentle swell, like paisleys carried on a slow river',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const rowCount = Math.max(1, Math.round(rows * granularity));
    const rowH = height / rowCount;
    const tile = rowH * 0.95;
    const cols = Math.ceil(width / tile) + 2;

    // Phase offset by 0.5 cycle so t=0 sits mid-drift (not at the wrap seam).
    const phase = loopPhase(options.timeSec, 4, driftCycles) + Math.PI;
    const cyclePos = (phase / (Math.PI * 2)) % 1;

    // `hexColor` must be a plain hex — lighten() rejects rgba strings.
    function drawBoteh(cx: number, cy: number, s: number, rot: number, hexColor: string): void {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.beginPath();
      // Teardrop with a curled tip — boteh silhouette via bezier.
      ctx.moveTo(0, -s * 0.5);
      ctx.bezierCurveTo(s * 0.55, -s * 0.45, s * 0.5, s * 0.25, 0, s * 0.5);
      ctx.bezierCurveTo(-s * 0.45, s * 0.3, -s * 0.35, -s * 0.1, -s * 0.05, -s * 0.35);
      ctx.bezierCurveTo(-s * 0.02, -s * 0.45, 0, -s * 0.5, 0, -s * 0.5);
      ctx.closePath();
      ctx.fillStyle = withAlpha(hexColor, 0.92);
      ctx.fill();
      // Inner droplet highlight.
      ctx.beginPath();
      ctx.arc(0, s * 0.05, s * 0.16, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(lighten(hexColor, 0.35), 0.9);
      ctx.fill();
      ctx.restore();
    }

    for (let r = 0; r < rowCount; r++) {
      const cy0 = (r + 0.5) * rowH;
      // Alternate flow direction per row, staggered speed.
      const dir = r % 2 === 0 ? 1 : -1;
      const speed = 1 + (r % 3) * 0.4;
      const shift = dir * cyclePos * speed * tile;
      const rowColor = palette[r % palette.length];
      for (let c = -1; c < cols; c++) {
        // Wrap the column position into the visible band.
        const cx = c * tile + (((shift % tile) + tile) % tile);
        // Vertical bob driven by the loop phase + per-tile offset.
        const bob = Math.sin(phase + c * 0.9 + r) * rowH * 0.12;
        const rot = dir > 0 ? 0.2 : Math.PI - 0.2;
        drawBoteh(cx, cy0 + bob, tile * 0.42, rot, rowColor);
      }
    }
  },
};
