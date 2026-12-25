import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shards',
    label: 'Shard Density',
    min: 4,
    max: 11,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'glintCycles',
    label: 'Glint Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * shard-glint-sweep — a field of irregular triangular glass shards over which a
 * single bright glint sweeps along a fixed diagonal, lighting each shard as the
 * highlight line passes its centroid.
 *
 * Motion: the glint line's diagonal offset advances over the loop and wraps
 * (t=0 ≡ t=4s); whichever shards the line crosses flare white. Shard geometry
 * is fully structural (built from a fixed jittered grid), so only light moves.
 */
// scheme-mode: indexed — each shard takes a fixed fgColor, flared toward white as the diagonal glint crosses its centroid
export const shardGlintSweep: PatternGenerator = {
  name: 'shard-glint-sweep',
  displayName: 'Shard Glint Sweep',
  description: 'Irregular triangular glass shards over which a single bright diagonal glint sweeps, flaring each shard as the highlight crosses it',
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
    const shards = Math.round(getParam(options, paramDefs, 'shards'));
    const glintCycles = Math.round(getParam(options, paramDefs, 'glintCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the shard grid resolution (smaller/larger shards).
    const cols = Math.max(2, Math.round(shards * granularity));
    const rows = Math.max(2, Math.round(cols * (height / width)));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, glintCycles);
    const glint = (phase / (Math.PI * 2)) % 1; // diagonal offset in [0,1)

    const cw = width / cols;
    const ch = height / rows;

    let n = 0;
    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        // Deterministic jitter of the cell corners (structural only).
        const jx = Math.sin((c * 12.9 + r * 78.2)) * 0.5 + 0.5;
        const jy = Math.sin((c * 39.3 + r * 11.1)) * 0.5 + 0.5;
        const x0 = c * cw;
        const y0 = r * ch;
        // Split each jittered quad into two shards along a diagonal.
        const px = x0 + jx * cw * 0.6;
        const py = y0 + jy * ch * 0.6;
        const quads: [number, number][][] = [
          [[x0, y0], [x0 + cw, y0], [px, py]],
          [[x0 + cw, y0], [x0 + cw, y0 + ch], [px, py]],
          [[x0 + cw, y0 + ch], [x0, y0 + ch], [px, py]],
          [[x0, y0 + ch], [x0, y0], [px, py]],
        ];
        for (const tri of quads) {
          const cxp = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
          const cyp = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
          // Diagonal coordinate of centroid in [0,1].
          const diag = ((cxp / width) + (cyp / height)) / 2;
          let d = Math.abs(diag - glint);
          if (d > 0.5) d = 1 - d;
          const flare = Math.max(0, 1 - d * 8);
          const base = palette[n % palette.length];
          ctx.fillStyle = lerpColor(base, '#ffffff', flare);
          ctx.beginPath();
          ctx.moveTo(tri[0][0], tri[0][1]);
          ctx.lineTo(tri[1][0], tri[1][1]);
          ctx.lineTo(tri[2][0], tri[2][1]);
          ctx.closePath();
          ctx.fill();
          n++;
        }
      }
    }
  },
};
