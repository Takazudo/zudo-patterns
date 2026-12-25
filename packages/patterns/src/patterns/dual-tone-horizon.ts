import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Vertical position of the horizon line as a fraction of canvas height.
  { type: 'slider', key: 'horizon', label: 'Horizon', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.5 },
  // Width of the soft glowing seam where the two tones meet (fraction of height).
  { type: 'slider', key: 'seam', label: 'Seam Glow', min: 0.02, max: 0.3, step: 0.02, defaultValue: 0.12 },
  // Granularity divides each half into finer gradient steps for a smoother fade.
  granularityParam({ label: 'Fade Resolution' }),
];

/**
 * Dual Tone Horizon — the field split into an upper and lower color zone meeting
 * at a soft glowing seam, each zone fading gently away from the horizon line. A
 * minimal two-color sky/ground composition.
 */
// scheme-mode: minimal-2 — two fg tones over the bg, meeting at a glowing seam
export const dualToneHorizon: PatternGenerator = {
  name: 'dual-tone-horizon',
  displayName: 'Dual Tone Horizon',
  description: 'Two color zones meeting at a soft glowing horizon seam, each fading away from the line',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const horizon = getParam(options, paramDefs, 'horizon');
    const seam = getParam(options, paramDefs, 'seam');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seeded tones for the sky and ground halves (consume rand() unconditionally).
    const a = Math.floor(rand() * fgColors.length);
    const b = Math.floor(rand() * fgColors.length);
    const topColor = fgColors[a % fgColors.length];
    const botColor = fgColors[(b + 1) % fgColors.length];

    const hy = height * horizon;
    // Granularity raises the number of gradient stops sampled per half.
    const steps = Math.max(2, Math.round(8 * granularity));

    const top = ctx.createLinearGradient(0, 0, 0, hy);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      // Densest near horizon, fading toward the top edge.
      top.addColorStop(t, withAlpha(topColor, 0.1 + 0.45 * t));
    }
    ctx.fillStyle = top;
    ctx.fillRect(0, 0, width, hy);

    const bot = ctx.createLinearGradient(0, hy, 0, height);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      bot.addColorStop(t, withAlpha(botColor, 0.55 - 0.45 * t));
    }
    ctx.fillStyle = bot;
    ctx.fillRect(0, hy, width, height - hy);

    // Soft glowing seam straddling the horizon line.
    const seamH = height * seam;
    const glow = ctx.createLinearGradient(0, hy - seamH, 0, hy + seamH);
    glow.addColorStop(0, withAlpha(topColor, 0));
    glow.addColorStop(0.5, withAlpha(botColor, 0.5));
    glow.addColorStop(1, withAlpha(botColor, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, hy - seamH, width, seamH * 2);
  },
};
