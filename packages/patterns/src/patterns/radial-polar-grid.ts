import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of concentric rings drawn out from the center.
  { type: 'slider', key: 'rings', label: 'Rings', min: 4, max: 18, step: 1, defaultValue: 9 },
  // Number of angular spokes radiating from the center.
  { type: 'slider', key: 'spokes', label: 'Spokes', min: 6, max: 36, step: 2, defaultValue: 16 },
  // Stroke weight of the polar grid lines.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Ring Scale' }),
];

/**
 * Radial Polar Grid — a polar coordinate grid: concentric rings crossed by
 * radial spokes from the canvas center, like a radar plot or protractor field.
 * Granularity scales the ring spacing about the (already centered) origin.
 */
// scheme-mode: semantic — bg field with concentric rings + radial spokes from the fg pool
export const radialPolarGrid: PatternGenerator = {
  name: 'radial-polar-grid',
  displayName: 'Radial Polar Grid',
  description: 'Concentric rings crossed by radial spokes from the canvas center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rings = getParam(options, paramDefs, 'rings');
    const spokes = getParam(options, paramDefs, 'spokes');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 2;
    // Granularity scales ring spacing about center; over-scan rings past the corner.
    const ringStep = (Math.min(width, height) / 2 / rings) / granularity;
    const ringCount = Math.ceil(maxR / ringStep) + 2;

    const ringColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const spokeColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    ctx.lineWidth = weight;

    // Radial spokes (extend past the canvas corners).
    ctx.strokeStyle = withAlpha(spokeColor, 0.85);
    for (let s = 0; s < spokes; s++) {
      const ang = (s / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * maxR, cy + Math.sin(ang) * maxR);
      ctx.stroke();
    }

    // Concentric rings.
    ctx.strokeStyle = ringColor;
    for (let i = 1; i <= ringCount; i++) {
      const r = i * ringStep;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
