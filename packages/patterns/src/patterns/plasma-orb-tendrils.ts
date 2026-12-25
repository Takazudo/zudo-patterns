import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tendrils',
    label: 'Tendril Count',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'writhe',
    label: 'Writhe Amount',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * plasma-orb-tendrils — a luminous central plasma orb that breathes while a
 * crown of curling electric tendrils whips around it. Each tendril is a glowing
 * polyline whose joints wobble on sin/cos terms keyed to the loop phase, so the
 * whole ball pulses and the arms sweep a full turn over the loop (seamless).
 */
// scheme-mode: indexed — orb core + tendrils cycle through fgColors
export const plasmaOrbTendrils: PatternGenerator = {
  name: 'plasma-orb-tendrils',
  displayName: 'Plasma Orb Tendrils',
  description: 'A glowing plasma ball that pulses at the center while curling electric tendrils whip and sweep around it',
  paramDefs,

  animatable: {
    defaultDurationMs: 5000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const tendrils = Math.round(getParam(options, paramDefs, 'tendrils'));
    const writhe = getParam(options, paramDefs, 'writhe');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 5, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const orbR = (minDim * 0.16) / granularity;
    const reach = minDim * 0.55;

    // Breathing glow halo around the orb core.
    const pulse = 0.7 + 0.3 * Math.sin(phase);
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, orbR * (2.4 + pulse));
    const core = lighten(palette[0], 0.5);
    halo.addColorStop(0, withAlpha(core, 0.95));
    halo.addColorStop(0.4, withAlpha(palette[0], 0.55 * pulse));
    halo.addColorStop(1, withAlpha(palette[0 % palette.length], 0));
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, width, height);

    ctx.lineCap = 'round';
    const segs = Math.max(8, Math.floor(14 * granularity));
    for (let t = 0; t < tendrils; t++) {
      const baseAng = (t / tendrils) * Math.PI * 2 + phase;
      const col = palette[t % palette.length];
      ctx.strokeStyle = withAlpha(lighten(col, 0.25), 0.7);
      ctx.lineWidth = Math.max(1, minDim * 0.012);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(baseAng) * orbR, cy + Math.sin(baseAng) * orbR);
      for (let s = 1; s <= segs; s++) {
        const f = s / segs;
        const r = orbR + reach * f;
        const swirl = baseAng + writhe * Math.sin(phase * 2 + f * 6 + t) * (1 + f * 2);
        const x = cx + Math.cos(swirl) * r;
        const y = cy + Math.sin(swirl) * r;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Bright orb core on top of its tendrils.
    const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, orbR);
    coreGrad.addColorStop(0, lighten(core, 0.4));
    coreGrad.addColorStop(1, palette[1 % palette.length]);
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, orbR * (1 + 0.12 * Math.sin(phase * 2)), 0, Math.PI * 2);
    ctx.fill();
  },
};
