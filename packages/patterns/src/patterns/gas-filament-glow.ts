import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'filaments',
    label: 'Filament Count',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'waver',
    label: 'Waver Amount',
    min: 0.05,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * gas-filament-glow — long luminous threads of ionized gas stretching across the
 * frame, each a wavering glowing polyline whose vertices are displaced by 2D
 * noise sampled along a closed loop in noise space (driven by loopPhase), so the
 * filaments writhe and return to their start seamlessly. Soft additive glow.
 */
// scheme-mode: indexed — each filament a distinct fgColor
export const gasFilamentGlow: PatternGenerator = {
  name: 'gas-filament-glow',
  displayName: 'Gas Filament Glow',
  description: 'Long luminous threads of ionized gas stretching across the frame, wavering and glowing as they slowly writhe',
  paramDefs,

  animatable: {
    defaultDurationMs: 8000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const filaments = Math.round(getParam(options, paramDefs, 'filaments'));
    const waver = getParam(options, paramDefs, 'waver');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const phase = loopPhase(options.timeSec, 8, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const minDim = Math.min(width, height);
    const segs = Math.max(20, Math.floor(40 * granularity));
    // Closed loop in noise space → seamless writhing.
    const nz = Math.cos(phase);
    const nw = Math.sin(phase);

    ctx.lineCap = 'round';
    for (let f = 0; f < filaments; f++) {
      const baseY = ((f + 0.5) / filaments) * height;
      const ny = rand() * 100;
      const col = palette[f % palette.length];

      // Draw a wide soft pass then a bright thin core for the glow look.
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (let s = 0; s <= segs; s++) {
          const fx = s / segs;
          const x = fx * width;
          const n =
            noise(fx * 3 + nz, ny + nw) * 0.7 + noise(fx * 7 + nz, ny + 5 + nw) * 0.3;
          const y = baseY + n * height * waver;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (pass === 0) {
          ctx.strokeStyle = withAlpha(col, 0.18);
          ctx.lineWidth = Math.max(3, minDim * 0.03);
        } else {
          ctx.strokeStyle = withAlpha(lighten(col, 0.45), 0.85);
          ctx.lineWidth = Math.max(1, minDim * 0.006);
        }
        ctx.stroke();
      }
    }
  },
};
