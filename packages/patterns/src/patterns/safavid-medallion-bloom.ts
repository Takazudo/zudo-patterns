import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Medallion Petals',
    min: 8,
    max: 20,
    step: 1,
    defaultValue: 14,
  },
  granularityParam(),
];

/**
 * safavid-medallion-bloom — the central lobed medallion ("toranj") of a Safavid
 * carpet, a layered rosette of pointed petals around a core, ringed by satellite
 * buds. The medallion blooms: petals open and close as the core breathes.
 *
 * Motion: petal length and bud orbit on `sin(phase)` (single cycle), so the
 * bloom returns fully to its start at t=4s (seamless open/close).
 */
// scheme-mode: indexed — petal ink from fgColors, bloom tip lerped to accent
export const safavidMedallionBloom: PatternGenerator = {
  name: 'safavid-medallion-bloom',
  displayName: 'Safavid Medallion Bloom',
  description: 'The lobed central medallion of a Safavid carpet — a layered rosette of pointed petals ringed by satellite buds — that blooms open and closes again as its core breathes',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * (0.92 / granularity);

    const phase = loopPhase(options.timeSec, 4, 1);
    // cos-based so the bloom differs between phase 0 (rest) and phase π (mid-loop).
    const bloom = 0.5 - 0.5 * Math.cos(phase);

    // Two concentric petal rings.
    for (let ring = 0; ring < 2; ring++) {
      const ringR = R * (ring === 0 ? 0.95 : 0.6);
      const baseR = R * (ring === 0 ? 0.42 : 0.26);
      const count = petals - ring * 2;
      const twist = (ring * Math.PI) / count;
      for (let k = 0; k < count; k++) {
        const a = twist + (k / count) * Math.PI * 2;
        const tip = baseR + (ringR - baseR) * (0.5 + 0.5 * bloom);
        const ink = palette[(k + ring) % palette.length];
        const accent = palette[(k + ring + 1) % palette.length];
        const w = (Math.PI / count) * 0.7;
        // Pointed petal as a kite.
        ctx.fillStyle = lerpColor(lerpColor(ink, bg, 0.18), accent, bloom * 0.45);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a - w) * baseR, cy + Math.sin(a - w) * baseR);
        ctx.lineTo(cx + Math.cos(a) * tip, cy + Math.sin(a) * tip);
        ctx.lineTo(cx + Math.cos(a + w) * baseR, cy + Math.sin(a + w) * baseR);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Satellite buds orbiting just outside the medallion.
    const buds = Math.max(6, Math.round(petals * 0.6));
    for (let k = 0; k < buds; k++) {
      const a = (k / buds) * Math.PI * 2 + phase; // buds orbit once per loop
      const orbit = R * (1.02 + 0.06 * bloom);
      const bxp = cx + Math.cos(a) * orbit;
      const byp = cy + Math.sin(a) * orbit;
      ctx.fillStyle = lerpColor(palette[k % palette.length], bg, 0.3);
      ctx.beginPath();
      ctx.arc(bxp, byp, R * (0.05 + 0.03 * bloom), 0, Math.PI * 2);
      ctx.fill();
    }

    // Breathing core.
    ctx.fillStyle = lerpColor(palette[0 % palette.length], palette[1 % palette.length], bloom);
    ctx.beginPath();
    ctx.arc(cx, cy, R * (0.16 + 0.06 * bloom), 0, Math.PI * 2);
    ctx.fill();
  },
};
