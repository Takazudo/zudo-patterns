import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Maurer rose: sample a rose r = sin(n·θ) at θ = k·d degrees, connecting samples
  // with straight chords. n = rose petals, d = the walk-step in degrees.
  { type: 'slider', key: 'petals', label: 'Rose Petals (n)', min: 2, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'walkDegrees', label: 'Walk Step (d°)', min: 19, max: 175, step: 1, defaultValue: 71 },
  // Overlaid bursts, each with a different d so the web densifies.
  { type: 'slider', key: 'burstCount', label: 'Bursts', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.3, max: 2.5, step: 0.1, defaultValue: 0.8 },
  // granularity (pgen#2095, B-type) scales the rose radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.4, advanced: true },
];

/**
 * Maurer web burst — the Maurer-rose construction: a rose r = sin(n·θ) is sampled
 * at θ = k·d degrees (k = 0..360) and consecutive sample points are joined by
 * straight chords, weaving a dense angular web. Multiple bursts with different d
 * overlay into a starburst.
 */
// scheme-mode: semantic — bg + maurer chords from fg pool
export const maurerWebBurst: PatternGenerator = {
  name: 'maurer-web-burst',
  displayName: 'Maurer Web Burst',
  description: 'Maurer-rose chord webs overlaid into an angular starburst',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const petals = getParam(options, paramDefs, 'petals');
    const walkDegrees = getParam(options, paramDefs, 'walkDegrees');
    const burstCount = getParam(options, paramDefs, 'burstCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * 0.95 * scale;
    const deg2rad = Math.PI / 180;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.3, lineWidth * Math.sqrt(scale));

    for (let b = 0; b < burstCount; b++) {
      // Vary the walk step per burst so overlays don't coincide.
      const d = walkDegrees + b * 2;
      const color = fgColors[(b + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.25);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let k = 0; k <= 360; k++) {
        const theta = k * d * deg2rad;
        const r = R * Math.sin(petals * theta);
        const x = cx + r * Math.cos(theta);
        const y = cy + r * Math.sin(theta);
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
