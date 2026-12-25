import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of concentric orbit bands radiating from the center.
  { type: 'slider', key: 'bandCount', label: 'Orbit Count', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Number of dots riding along each orbit band.
  { type: 'slider', key: 'dotCount', label: 'Dots Per Orbit', min: 4, max: 20, step: 1, defaultValue: 10 },
  // Radius of each orbiting dot in px.
  { type: 'slider', key: 'dotRadius', label: 'Dot Radius', min: 1.5, max: 5, step: 0.5, defaultValue: 3 },
  // Granularity scales the orbit-band spacing radially.
  granularityParam({ label: 'Orbit Spacing' }),
];

/**
 * Orbit Ring Bands — concentric orbit bands centered on the canvas, each band
 * carrying evenly spaced dots, like a planetary orbit chart. Already centered on
 * an explicit focal point, so granularity scales radial band spacing.
 */
// scheme-mode: semantic — bg + fgColors cycle per orbit band
export const orbitRingBands: PatternGenerator = {
  name: 'orbit-ring-bands',
  displayName: 'Orbit Ring Bands',
  description: 'Concentric orbit bands of dots radiating from the canvas center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const dotCount = Math.round(getParam(options, paramDefs, 'dotCount'));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);
    const phase = rand() * Math.PI * 2;

    const cx = width / 2;
    const cy = height / 2;
    // Diagonal reach so bands cover the corners; divide by granularity so higher = wider spacing.
    const reach = Math.sqrt(cx * cx + cy * cy);
    const bandStep = (reach / bandCount) / granularity;

    for (let b = 1; b <= bandCount + Math.ceil(bandCount * granularity); b++) {
      const radius = b * bandStep;
      if (radius > reach + bandStep) break;
      ctx.fillStyle = fgColors[(offset + b) % fgColors.length];
      const n = dotCount + b;
      for (let d = 0; d < n; d++) {
        const a = phase + (d / n) * Math.PI * 2 + b * 0.2;
        const px = cx + Math.cos(a) * radius;
        const py = cy + Math.sin(a) * radius;
        ctx.beginPath();
        ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
