import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiers',
    label: 'Tower Tiers',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'cascadeCycles',
    label: 'Cascade Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * gopuram-cascade — stacked stepped tiers of a Dravidian temple gopuram tower
 * across which a wave of illumination cascades top to bottom, lighting each
 * narrowing tier in turn like the festival oil-lamps of a temple being lit from
 * the crown downward and fading after.
 *
 * Motion: the lit position descends through the tier index, driven by loopPhase
 * and wrapping once per loop so the cascade re-enters the top seamlessly at t=4s.
 */
// scheme-mode: indexed — each tier band takes a different fgColor
export const gopuramCascade: PatternGenerator = {
  name: 'gopuram-cascade',
  displayName: 'Gopuram Cascade',
  description: 'Stacked stepped tiers of a Dravidian gopuram tower lit by a wave of illumination cascading from crown to base like festival lamps kindled top-down',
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
    const tiers = Math.round(getParam(options, paramDefs, 'tiers'));
    const cascadeCycles = Math.round(getParam(options, paramDefs, 'cascadeCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const tierCount = Math.max(3, Math.round(tiers * granularity));
    const tierH = height / tierCount;

    const phase = loopPhase(options.timeSec, 4, cascadeCycles);
    // Lit front descends through normalized tier position once per cycle.
    const front = (phase / (Math.PI * 2)) % 1;

    // +4 tiers so granularity scale-up keeps the tower filling the canvas.
    for (let t = 0; t < tierCount + 4; t++) {
      const y = t * tierH;
      if (y > height) break;
      // Tiers taper toward the top, gopuram-style.
      const inset = (1 - t / (tierCount + 4)) * width * 0.18;
      const x0 = inset;
      const w = width - inset * 2;
      const norm = t / (tierCount + 4);
      // Brightness peaks when the descending front is at this tier.
      let d = Math.abs(norm - front);
      d = Math.min(d, 1 - d); // wrap-around distance
      const lit = Math.max(0, 1 - d * (tierCount + 4) * 0.5);
      const color = palette[t % palette.length];
      ctx.fillStyle = withAlpha(color, 0.4 + 0.6 * lit);
      ctx.fillRect(x0, y, w, Math.ceil(tierH) + 1);

      // Small kalasha-like notches along the tier ridge, brighter when lit.
      const notches = 3 + t;
      ctx.fillStyle = withAlpha(palette[(t + 1) % palette.length], 0.5 + 0.5 * lit);
      for (let n = 0; n < notches; n++) {
        const nx = x0 + ((n + 0.5) / notches) * w;
        const nr = tierH * (0.15 + 0.15 * lit);
        ctx.beginPath();
        ctx.moveTo(nx - nr, y);
        ctx.lineTo(nx, y - nr);
        ctx.lineTo(nx + nr, y);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
