import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'streakCount',
    label: 'Streak Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'streakWidth',
    label: 'Streak Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'leakOpacity',
    label: 'Leak Opacity',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.35,
  },
  // Granularity scales the band resolution within each streak (smoothness).
  granularityParam({ label: 'Streak Granularity' }),
];

/**
 * Light-leak foundation streaks — soft diagonal bands of colored light
 * bleeding across a dark base, evoking analog film light leaks. Each streak
 * is a translucent gradient stripe drawn at a slight angle.
 */
// scheme-mode: semantic — dark base + translucent fg leak streaks
export const lightLeakFoundationStreaks: PatternGenerator = {
  name: 'light-leak-foundation-streaks',
  displayName: 'Light Leak Foundation Streaks',
  description: 'Soft diagonal bands of colored light over a dark base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const streakCount = Math.max(1, Math.round(getParam(options, paramDefs, 'streakCount')));
    const streakWidth = getParam(options, paramDefs, 'streakWidth');
    const leakOpacity = getParam(options, paramDefs, 'leakOpacity');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base gradient endpoints; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const base2Idx = Math.floor(rand() * fgColors.length);
    const baseA = fgColors[baseIdx % fgColors.length];
    const baseB = fgColors[(base2Idx + 1) % fgColors.length];

    // Diagonal gradient base so the field is never empty.
    const diag = Math.sqrt(width * width + height * height);
    const baseBands = 48;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(Math.PI / 4);
    for (let i = 0; i < baseBands; i++) {
      const t = i / (baseBands - 1);
      ctx.fillStyle = lerpColor(baseA, baseB, t);
      const x = -diag / 2 + (i / baseBands) * diag;
      ctx.fillRect(x, -diag / 2, diag / baseBands + 1.5, diag);
    }
    ctx.restore();

    const bandsPerStreak = Math.max(8, Math.round(24 * granularity));

    // Each streak: translucent gradient stripe at a random angle/position.
    for (let s = 0; s < streakCount; s++) {
      const angle = (rand() - 0.5) * Math.PI; // -90°..90°
      const pos = rand(); // 0..1 across canvas
      const colorIdx = Math.floor(rand() * fgColors.length);
      const wJitter = rand();
      const color = fgColors[colorIdx % fgColors.length];
      const halfW = (streakWidth * (0.6 + wJitter * 0.8)) * diag * 0.5;
      const center = (pos - 0.5) * diag;

      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.rotate(angle);
      for (let i = 0; i < bandsPerStreak; i++) {
        const t = i / (bandsPerStreak - 1);
        // Triangular falloff across the stripe width → soft edges.
        const edge = 1 - Math.abs(t - 0.5) * 2;
        ctx.fillStyle = withAlpha(color, leakOpacity * edge);
        const x = center - halfW + t * halfW * 2;
        ctx.fillRect(x, -diag / 2, (halfW * 2) / bandsPerStreak + 1.5, diag);
      }
      ctx.restore();
    }
  },
};
