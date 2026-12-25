import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 5,
    max: 12,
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
 * rangoli-bloom — a tiled grid of radial rangoli stars that breathe: each star's
 * petals expand and contract in size and brightness together, so the whole
 * festive floor design appears to inhale and exhale in unison.
 *
 * Motion: petal radius and opacity are driven by a cosine of loopPhase, fully
 * symmetric so t=0 (smallest) maps back onto itself at t=4s.
 */
// scheme-mode: indexed — alternating petals take alternating fgColors
export const rangoliBloom: PatternGenerator = {
  name: 'rangoli-bloom',
  displayName: 'Rangoli Bloom',
  description: 'A grid of radial rangoli stars whose petals expand and brighten in unison then shrink back, like a festive floor design breathing',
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

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cells = Math.max(1, Math.round(2 * granularity));
    const cellW = width / cells;
    const cellH = height / cells;
    const baseR = Math.min(cellW, cellH) * 0.45;

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const bloom = (1 - Math.cos(phase)) / 2; // 0 → 1 → 0

    // +4 extra cells so granularity scale-up keeps the grid filled.
    for (let gy = 0; gy < cells + 4; gy++) {
      for (let gx = 0; gx < cells + 4; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        if (cx - baseR > width || cy - baseR > height) continue;
        const petalLen = baseR * (0.35 + 0.65 * bloom);
        for (let k = 0; k < points; k++) {
          const a = (k / points) * Math.PI * 2 + phase * 0.15;
          const color = palette[(gx + gy + k) % palette.length];
          ctx.fillStyle = withAlpha(color, 0.4 + 0.6 * bloom);
          const tipX = cx + Math.cos(a) * petalLen;
          const tipY = cy + Math.sin(a) * petalLen;
          const sideA = a + Math.PI / points;
          const sideB = a - Math.PI / points;
          const inner = baseR * 0.22;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(sideA) * inner, cy + Math.sin(sideA) * inner);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(cx + Math.cos(sideB) * inner, cy + Math.sin(sideB) * inner);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = withAlpha(palette[(gx + gy) % palette.length], 0.5 + 0.5 * bloom);
        ctx.beginPath();
        ctx.arc(cx, cy, baseR * 0.18, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
